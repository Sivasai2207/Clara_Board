/**
 * The chats with coding agents that work on the board (D-158, D-169). A chat's record lives on the machine it
 * runs on, in `.clara/.local/sessions/`; the board keeps a `chat_started` and a `chat_ended`
 * event for a ticket's chat, so its history and the numbers see it. `clara start` writes them
 * through `session.begin` and `session.end`, which no door offers.
 */
import { z } from 'zod';
import { chatIsLive, chatStore } from '../conductor/chats.js';
import { ULID } from '../env.js';
import { fail } from '../errors.js';
import { branchSchema, chatAgentSchema, chatModelSchema, effortSchema } from '../model/schemas.js';
import { CHAT_ROLES, CLAUDE_SESSION, chatSchema, listedChatSchema } from '../model/session.js';
import { CHAT_AGENT_NAMES, CHAT_EFFORTS, type ChatAgent } from '../model/types.js';
import { MODEL } from '../model/values.js';
import { idIn } from './common.js';
import { defineOperation } from './define.js';
import type { Transaction } from './tx.js';

const PEOPLE_AND_AGENTS = ['person', 'agent'] as const;

const chatIdIn = z.string().regex(ULID, 'must be a chat id, a ULID');

function chatsHere(tx: Transaction) {
  return tx.local === undefined ? undefined : chatStore(tx.local);
}

export const sessionList = defineOperation({
  name: 'session.list',
  title: 'List the chats on this machine',
  description:
    "The chats that work on this board from this machine, newest first: the ones open now first, each with its ticket, model, effort, branch, what it is doing (working, or waiting for the person), when it was last heard from and the last of Clara's tools it called. `clara start` makes a chat for a ticket; a chat that reaches Clara's MCP server any other way, such as the one planning the project, shows as a board chat. Name a ticket for its chats only. Chats are kept in .clara/.local, which is never committed, so each checkout sees its own; a board with no local folder, as in the hosted app, has none.",
  input: z.strictObject({
    ticket: z.string().trim().min(1).max(40).optional(),
    /** Only the chats open now. */
    live: z.boolean().default(false),
    limit: z.number().int().min(1).max(500).default(50),
  }),
  output: z.strictObject({
    chats: z.array(listedChatSchema),
    /** Whether this checkout has any recorded ticket chat, independent of display filters and pagination. */
    hasTicketChat: z.boolean().optional(),
    /** How many chats are open now, whatever the filter. */
    live: z.number().int().min(0),
    /** How many of those wait for the person. */
    waiting: z.number().int().min(0),
  }),
  callers: PEOPLE_AND_AGENTS,
  doors: ['cli', 'rest', 'sdk'],
  readOnly: true,
  async run(tx, input) {
    const store = chatsHere(tx);
    if (store === undefined) return { chats: [], live: 0, waiting: 0 };
    const { chats: all, unreadable } = await store.list();
    for (const key of unreadable) {
      tx.warn(`The chat record ${key} could not be read; it was left alone.`);
    }
    const listed = all.map((chat) => ({ ...chat, live: chatIsLive(chat, tx.now) }));
    const open = listed.filter((chat) => chat.live);
    const ticket = input.ticket === undefined ? undefined : tx.ticketId(input.ticket);
    const chosen = listed
      .filter((chat) => ticket === undefined || chat.ticket === ticket)
      .filter((chat) => !input.live || chat.live)
      // The open ones first, each group newest first.
      .sort((a, b) => Number(b.live) - Number(a.live));
    return {
      chats: chosen.slice(0, input.limit),
      hasTicketChat: all.some((chat) => chat.role === 'ticket' && Boolean(chat.ticket?.trim())),
      live: open.length,
      waiting: open.filter((chat) => chat.state === 'waiting').length,
    };
  },
});

export const sessionBegin = defineOperation({
  name: 'session.begin',
  title: 'Record that a chat started',
  description:
    "Records a chat with a coding agent on this machine and, for a ticket's chat, a `chat_started` event on the ticket.",
  input: z.strictObject({
    chat: chatIdIn,
    role: z.enum(CHAT_ROLES),
    id: idIn.optional(),
    /** The agent the chat runs; Claude Code when not given. */
    agent: chatAgentSchema.optional(),
    model: chatModelSchema.optional(),
    effort: effortSchema.optional(),
    claude_session: z.string().regex(CLAUDE_SESSION).optional(),
    cwd: z.string().min(1).max(4096),
    branch: branchSchema.optional(),
    host: z.string().min(1).max(255),
    pid: z.number().int().min(1),
    /** True when the chat carries on an earlier one of the ticket's. */
    resumes: z.boolean().optional(),
  }),
  output: z.strictObject({ chat: chatSchema }),
  callers: PEOPLE_AND_AGENTS,
  doors: [],
  readOnly: false,
  async run(tx, input) {
    checkChatChoice(input.agent ?? 'claude', input.model, input.effort);
    const store = chatsHere(tx);
    if (store === undefined) {
      throw fail(
        'NO_RUN',
        'Chats are kept on the machine they run on, and this board has no local folder here.',
        'Start a chat from a checkout of the board, with `clara start`.',
      );
    }
    const ticket = input.id === undefined ? undefined : tx.ticket(input.id);
    const chat = chatSchema.parse({
      v: 1,
      id: input.chat,
      role: input.role,
      ...(ticket !== undefined && { ticket: ticket.id }),
      actor: tx.actor,
      ...(input.agent !== undefined && input.agent !== 'claude' && { agent: input.agent }),
      ...(input.model !== undefined && { model: input.model }),
      ...(input.effort !== undefined && { effort: input.effort }),
      ...(input.claude_session !== undefined && { claude_session: input.claude_session }),
      cwd: input.cwd,
      ...(input.branch !== undefined && { branch: input.branch }),
      host: input.host,
      pid: input.pid,
      state: 'working',
      started: tx.ts,
      seen: tx.ts,
      beat: tx.ts,
      calls: 0,
    });
    if (ticket !== undefined) {
      tx.emit('chat_started', {
        ticket: ticket.id,
        data: {
          chat: chat.id,
          ...(chat.agent !== undefined && { agent: chat.agent }),
          ...(chat.model !== undefined && { model: chat.model }),
          ...(chat.effort !== undefined && { effort: chat.effort }),
          ...(chat.branch !== undefined && { branch: chat.branch }),
          ...(input.resumes === true && { resumes: true }),
        },
      });
    }
    // A ticket's chat is written once its event is, so the board never shows a chat its log
    // does not have. Any other chat has no event, and nothing to commit.
    if (ticket === undefined) await store.save(chat);
    else tx.afterCommit(() => store.save(chat));
    return { chat };
  },
});

export const sessionEnd = defineOperation({
  name: 'session.end',
  title: 'Record that a chat ended',
  description:
    "Marks a Claude Code chat as ended and, for a ticket's chat, records a `chat_ended` event with how long it was open, how long it waited for the person and the tokens its transcript reported.",
  input: z.strictObject({
    chat: chatIdIn,
    exit_code: z.number().int().optional(),
  }),
  output: z.strictObject({ chat: chatSchema.optional() }),
  callers: PEOPLE_AND_AGENTS,
  doors: [],
  readOnly: false,
  async run(tx, input) {
    const store = chatsHere(tx);
    const chat = store === undefined ? undefined : await store.get(input.chat);
    if (store === undefined || chat === undefined) return {};
    const ended = {
      ...chat,
      state: 'ended' as const,
      ended: tx.ts,
      beat: tx.ts,
      ...(input.exit_code !== undefined && { exit_code: input.exit_code }),
    };
    if (chat.ticket !== undefined && tx.findTicket(chat.ticket) !== undefined) {
      tx.emit('chat_ended', {
        ticket: chat.ticket,
        data: {
          chat: chat.id,
          duration_s: Math.max(0, Math.round((tx.now.getTime() - Date.parse(chat.started)) / 1000)),
          calls: chat.calls,
          ...(chat.model !== undefined && { model: chat.model }),
          ...(chat.effort !== undefined && { effort: chat.effort }),
          // What the chat's transcript reported, never an estimate (D-176).
          ...(chat.tokens !== undefined && { tokens: chat.tokens }),
          ...(chat.waited_s !== undefined && { waited_s: chat.waited_s }),
        },
      });
    }
    const write = async () => {
      await store.update(chat.id, () => ended);
    };
    if (tx.events.length === 0) await write();
    else tx.afterCommit(write);
    return { chat: ended };
  },
});

/**
 * Checks a chat's model and effort against what its agent takes (D-169), and refuses what it
 * does not: Claude Code takes its own aliases and `claude-` ids, another agent any plain model
 * name, and each agent only the efforts it documents.
 */
export function checkChatChoice(agent: ChatAgent, model?: string, effort?: string): void {
  const name = CHAT_AGENT_NAMES[agent];
  if (agent === 'claude' && model !== undefined && !MODEL.test(model)) {
    throw fail(
      'INVALID_INPUT',
      `--model must be haiku, sonnet, opus, fable or a model id that starts with claude-, not "${model.slice(0, 60)}".`,
      'Write --model sonnet, or name the agent the model belongs to with --agent.',
    );
  }
  if (effort === undefined) return;
  const takes = CHAT_EFFORTS[agent];
  if (!takes.includes(effort as never)) {
    throw fail(
      'INVALID_INPUT',
      takes.length === 0
        ? `${name} takes no effort from Clara, so --effort ${effort} cannot be passed on.`
        : `${name} takes an effort of ${takes.join(', ')}, not ${effort}.`,
      takes.length === 0 ? 'Leave --effort out.' : `Write --effort ${takes.at(-1)}.`,
    );
  }
}

/** The command that refines a ticket, as a person types it: from a checked id and model. */
export function refineCommand(id: string, model?: string): string {
  return ['npx clara refine', id, ...(model === undefined ? [] : ['--model', model])].join(' ');
}

/**
 * The command that opens a chat on a ticket, as a person types it. Every word comes from a
 * checked id, agent, model or effort: nothing a ticket's text says reaches it.
 */
export function startCommand(
  id: string,
  model?: string,
  effort?: string,
  agent: ChatAgent = 'claude',
): string {
  return [
    'npx clara start',
    id,
    ...(agent === 'claude' ? [] : ['--agent', agent]),
    ...(model === undefined ? [] : ['--model', model]),
    ...(effort === undefined ? [] : ['--effort', effort]),
  ].join(' ');
}

export const sessionOpen = defineOperation({
  name: 'session.open',
  title: 'Open a chat on a ticket in a terminal',
  description:
    "Opens a terminal on the machine serving the board and runs `clara start` there for the ticket, with the agent given (Claude Code when none is) and the model and effort given, or for Claude Code the ticket's own (D-159, D-169). An effort the agent does not take is refused. With `refine`, it runs `clara refine` for the ticket instead, whose rewrite comes back as a plan to review. `clara serve` opens one on macOS, Linux and Windows (D-172); on the hosted and static boards the answer gives the command to run instead. The chat itself runs in that terminal, and is stopped there.",
  input: z.strictObject({
    id: idIn,
    /** The agent to chat with; Claude Code when not given (D-169). */
    agent: chatAgentSchema.optional(),
    model: chatModelSchema.optional(),
    effort: effortSchema.optional(),
    /** Runs `clara refine` for the ticket instead of opening a chat on it. */
    refine: z.boolean().optional(),
  }),
  output: z.strictObject({
    id: z.string(),
    agent: chatAgentSchema,
    /**
     * The model and effort the chat opens with: the ones asked for, or for Claude Code the
     * ticket's own, which name Claude models.
     */
    model: chatModelSchema.optional(),
    effort: effortSchema.optional(),
    /** True when the terminal runs `clara refine` rather than a chat. */
    refine: z.boolean().optional(),
    /** The command a person runs in the project to open the same chat. */
    command: z.string(),
    /** True when a terminal was opened on the machine serving the board. */
    opened: z.boolean(),
    /** The terminal that was opened, or why none was. */
    note: z.string().optional(),
  }),
  callers: ['person'],
  doors: ['rest'],
  readOnly: true,
  async run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (ticket.status === 'done') {
      throw fail(
        'CLAIM_STATUS',
        `${ticket.id} is done; there is nothing to open a chat on.`,
        `Reopen it first with \`clara move ${ticket.id} todo\`.`,
        { ticket: ticket.id },
      );
    }
    if (input.refine === true) {
      if (ticket.type === 'epic') {
        throw fail(
          'INVALID_INPUT',
          `${ticket.id} is an epic; refine its stories, or split it with \`clara split ${ticket.id}\`.`,
          `Refine a story with \`clara refine <id>\`.`,
          { ticket: ticket.id },
        );
      }
      const model = input.model ?? ticket.model;
      return {
        id: ticket.id,
        agent: 'claude' as const,
        ...(model !== undefined && { model }),
        refine: true,
        command: refineCommand(ticket.id, model),
        opened: false,
        note: 'This board cannot open a terminal. Run the command in the project instead.',
      };
    }
    const agent = input.agent ?? 'claude';
    const claude = agent === 'claude';
    const model = input.model ?? (claude ? ticket.model : undefined);
    const effort = input.effort ?? (claude ? ticket.effort : undefined);
    checkChatChoice(agent, model, effort);
    return {
      id: ticket.id,
      agent,
      ...(model !== undefined && { model }),
      ...(effort !== undefined && { effort }),
      command: startCommand(ticket.id, model, effort, agent),
      opened: false,
      note: 'This board cannot open a terminal. Run the command in the project instead.',
    };
  },
});
