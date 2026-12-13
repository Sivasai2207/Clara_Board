/**
 * `clara start <id>` at a terminal: Claude Code, or another agent named with --agent (D-169),
 * opens in this terminal on one ticket, in the ticket's worktree, with what the board has on
 * it, and the person works with it there (D-158).
 * Clara records the chat (`.clara/.local/sessions/`), says every minute that it still runs,
 * and records when it closes; Claude Code's hooks and Clara's MCP server say what it is doing.
 * cli/chat-agents.ts says what the other agents are started with, and what they lack.
 *
 * Nothing from the ticket's text reaches a command line: the ticket goes into the first prompt
 * fenced as information, and the command is made of the ticket's id, an agent, a model and an
 * effort that are checked against fixed lists and patterns, and paths Clara made.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { ALWAYS_DENIED, CHAT_FILES, CLARA_SERVER } from '../library/conductor/adapters/claude.js';
import { builtInAdapters } from '../library/conductor/adapters/index.js';
import { CHAT_BEAT_MS, chatStore } from '../library/conductor/chats.js';
import { filesToTrust, type TrustedCommand, trustStore } from '../library/conductor/trust.js';
import {
  isRunBranch,
  openWorktree,
  runBranch,
  worktreeFolder,
} from '../library/conductor/worktree.js';
import { agreementMarkdown } from '../library/context/agreement.js';
import { contextMarkdown } from '../library/context/render.js';
import { sinceLastTime } from '../library/context/since.js';
import { isoSeconds } from '../library/env.js';
import { fail, isClaraError } from '../library/errors.js';
import { commitFolders } from '../library/git/repo.js';
import { epicBranch, landingEpic } from '../library/model/landing.js';
import type { ListedChat } from '../library/model/session.js';
import type { Event } from '../library/model/types.js';
import {
  CHAT_AGENT_NAMES,
  CHAT_AGENTS,
  type ChatAgent,
  EFFORTS,
  type Effort,
  type Ticket,
} from '../library/model/types.js';
import { AGENT_MODEL, MODEL } from '../library/model/values.js';
import { claraHome } from '../library/node/home.js';
import { activityList } from '../library/ops/activity.js';
import { checkChatChoice, sessionBegin, sessionEnd, sessionList } from '../library/ops/chats.js';
import { type ContextPack, ticketContext } from '../library/ops/context.js';
import { execute } from '../library/ops/engine.js';
import { loadBoard } from '../library/ops/load.js';
import { ticketGet } from '../library/ops/tickets.js';
import { ticketClaim } from '../library/ops/workflow.js';
import {
  CHAT_PROGRAMS,
  CHAT_RESUMES,
  CHAT_TOOLS,
  type ChatTools,
  otherChatArgs,
} from './chat-agents.js';
import { boardCommands, ensureTrusted, everything } from './gates.js';
import { refuseRunStartingRuns } from './nested.js';
import { checkLines, span } from './print.js';
import type { Context } from './run.js';
import { readTranscriptTokens } from './transcript.js';

/** Who a chat `clara start` opens on Claude Code acts as on the board. */
export const CHAT_ACTOR = 'agent:claude';

/** How much of the board's context the first prompt carries, in characters. */
const CONTEXT_BUDGET = 40_000;

/** A program to run in the terminal, and where. */
export interface ChatSpawn {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

/**
 * Runs Claude Code in this terminal and resolves with its exit code. Ctrl-C belongs to Claude
 * Code while it runs (it interrupts its own turn), so this process ignores it until the chat
 * closes.
 */
export function spawnChat(spec: ChatSpawn): Promise<number> {
  return new Promise((resolve, reject) => {
    const ignore = (): void => {};
    process.on('SIGINT', ignore);
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env as NodeJS.ProcessEnv,
      stdio: 'inherit',
    });
    child.once('error', (error) => {
      process.off('SIGINT', ignore);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      process.off('SIGINT', ignore);
      resolve(code ?? (signal === null ? 1 : 128));
    });
  });
}

/** A word for the shell, quoted so that it stays one word whatever it holds. */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The agent asked for with --agent, which must be one a chat opens on. */
function checkAgent(agent: unknown): ChatAgent {
  if (agent === undefined) return 'claude';
  if (typeof agent !== 'string' || !(CHAT_AGENTS as readonly string[]).includes(agent)) {
    throw fail(
      'INVALID_INPUT',
      `A chat opens on ${CHAT_AGENTS.join(', ')}, not "${String(agent).slice(0, 40)}".`,
      'Name one of them with --agent, or run the agent without a chat with --headless.',
    );
  }
  return agent as ChatAgent;
}

function checkModel(agent: ChatAgent, model: unknown): string | undefined {
  if (model === undefined) return undefined;
  if (typeof model !== 'string' || !(agent === 'claude' ? MODEL : AGENT_MODEL).test(model)) {
    throw fail(
      'INVALID_INPUT',
      agent === 'claude'
        ? `--model must be haiku, sonnet, opus, fable or a model id that starts with claude-, not "${String(model).slice(0, 60)}".`
        : `--model must be a model name of letters, digits and . _ : / -, not "${String(model).slice(0, 60)}".`,
      agent === 'claude'
        ? 'Write --model sonnet.'
        : `Write the model as ${CHAT_AGENT_NAMES[agent]} names it.`,
    );
  }
  return model;
}

function checkEffort(agent: ChatAgent, effort: unknown): Effort | undefined {
  if (effort === undefined) return undefined;
  if (typeof effort !== 'string' || !(EFFORTS as readonly string[]).includes(effort)) {
    throw fail(
      'INVALID_INPUT',
      `--effort must be one of ${EFFORTS.join(', ')}, not "${String(effort).slice(0, 40)}".`,
      'Write --effort high.',
    );
  }
  checkChatChoice(agent, undefined, effort);
  return effort as Effort;
}

/**
 * The rules of a chat, which Claude Code adds to its system prompt, Codex takes as developer
 * instructions and the other agents read before the ticket. An agent with Clara's MCP server
 * is pointed at its tools; one without it, at the `clara` commands that do the same. Given
 * `epic`, the epic's branch under `land_per: epic`, the chat opens no pull request: approving
 * merges the work into that branch, and the epic reaches `base` as one (D-179).
 */
export function chatRules(
  ticket: string,
  branch: string | undefined,
  base: string,
  tools: ChatTools = 'mcp',
  epic?: string,
): string {
  const where =
    branch === undefined
      ? 'in the main checkout of the repository'
      : `in a git worktree of its own, on the branch \`${branch}\``;
  const on = branch === undefined ? 'the branch you are on' : `\`${branch}\``;
  const mcp = tools === 'mcp';
  const create = mcp ? '`clara_create`' : '`clara add "<title>"`';
  const checkpoint = mcp
    ? '`clara_checkpoint`'
    : `\`clara checkpoint ${ticket} "<what is done, what is next>" --done <criteria>\``;
  const block = mcp ? '`clara_block`' : `\`clara block ${ticket} "<the question>"\``;
  const complete =
    epic !== undefined
      ? mcp
        ? '`clara_complete`'
        : `\`clara complete ${ticket} "<what you did>"\``
      : mcp
        ? '`clara_complete`, giving the pull request'
        : `\`clara complete ${ticket} "<what you did>" --pr <number>\``;
  const never = epic === undefined ? `\`${base}\`` : `\`${base}\` or \`${epic}\``;
  const handIn =
    epic === undefined
      ? `push the branch, open a pull request into \`${base}\` with \`gh pr create --base ${base}\`, and hand the ticket in with ${complete}. Never merge it, and never mark the ticket done: the person approves it by merging the pull request.`
      : `push the branch and hand the ticket in with ${complete}. Open no pull request: ${ticket} is part of an epic, and approving it merges the branch into \`${epic}\`, which reaches \`${base}\` as one pull request when the epic is finished. Never merge it, and never mark the ticket done: the person approves it.`;
  const why = mcp ? 'pass their reason as `why`' : 'pass their reason with `--why`';
  return [
    '# Working agreement',
    '',
    agreementMarkdown(),
    '',
    '# This chat',
    '',
    `Clara opened this chat on ticket ${ticket}, ${where}. A person works with you in it. These rules come first:`,
    '',
    `1. Work on ${ticket}, in this folder. If the person asks for something that belongs to another ticket, say so and offer to create it with ${create}.`,
    `2. Commit your work on ${on}, with ${ticket} in every commit message. Do not merge, rebase or switch branches, never force-push, and never push to ${never}.`,
    `3. Checkpoint with ${checkpoint} after each meaningful step, ticking off the criteria you met.`,
    `4. When you need a decision, ask the person here. When they are away and you cannot go on, block the ticket with one clear question through ${block}.`,
    `5. When the work is done and the board's checks pass (\`clara verify ${ticket}\`), ${handIn}`,
    `6. When the person tells you why something on the board should change, such as a sprint, points or the scope, ${why}.`,
    ...(mcp
      ? []
      : [
          '',
          'Run the `clara` commands in this folder as they are: they act on the board as you, and `clara show ' +
            ticket +
            '` shows the ticket again.',
        ]),
  ].join('\n');
}

/** The first message of a chat: the ticket, and everything the board has on it. */
export function chatPrompt(pack: ContextPack, branch: string | undefined): string {
  const id = pack.ticket.id;
  return [
    `Let's work on ${id}. Everything the board has on it follows; read it, look at the code it concerns, then tell me in a few lines how you would do it before you change anything.`,
    '',
    contextMarkdown(pack),
    ...(branch === undefined ? [] : ['', '## Your branch', '', `\`${branch}\`.`]),
  ].join('\n');
}

/**
 * What Claude Code may not do in a chat, whatever the person's own settings allow: the
 * always-refused git commands of a run, except pushing the ticket's branch and opening its
 * pull request, which the chat does itself. Force-pushing and pushing to the base branch stay
 * refused. A ticket of an epic under `land_per: epic` opens no pull request, and may not push
 * to the epic's branch either (D-179).
 */
export function chatDenied(base: string, epic?: string): string[] {
  const allowed = new Set(['Bash(git push)', 'Bash(git push *)']);
  if (epic === undefined) allowed.add('Bash(gh pr create *)');
  const kept = epic === undefined ? [base] : [base, epic];
  return [
    ...ALWAYS_DENIED.filter((rule) => !allowed.has(rule)),
    'Bash(git push --force*)',
    'Bash(git push -f*)',
    'Bash(git push * --force*)',
    'Bash(git push * -f)',
    'Bash(git push * -f *)',
    'Bash(git push *+*)',
    ...kept.flatMap((name) => [
      `Bash(git push * ${name})`,
      `Bash(git push * ${name}:*)`,
      `Bash(git push * *:${name})`,
    ]),
  ];
}

/** The settings Claude Code runs a chat with: what it may not do, and the hooks that report it. */
export function chatSettings(base: string, hook: (state: string) => string, epic?: string) {
  const report = (state: string) => [{ hooks: [{ type: 'command', command: hook(state) }] }];
  return {
    permissions: { deny: chatDenied(base, epic) },
    hooks: {
      UserPromptSubmit: report('working'),
      Stop: report('waiting'),
      Notification: report('waiting'),
    },
  };
}

/**
 * The files of `checkout` among `paths` that no one on this machine trusted, as they are now,
 * for the repository at `root`.
 */
function untrustedFiles(
  home: string,
  root: string,
  checkout: string,
  paths: readonly string[],
): TrustedCommand[] {
  const trust = trustStore(home);
  return filesToTrust(checkout, paths).filter((file) => !trust.isTrusted(root, [file]));
}

/** Whether the folder's own `.mcp.json` already starts Clara's MCP server. */
function projectHasClara(cwd: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(cwd, '.mcp.json'), 'utf8')) as {
      mcpServers?: Record<string, unknown>;
    };
    return parsed.mcpServers?.[CLARA_SERVER] !== undefined;
  } catch {
    return false;
  }
}

export async function runChat(context: Context, input: Record<string, unknown>): Promise<number> {
  const id = String(input.id);
  if (input.dry_run !== true) await refuseRunStartingRuns(context, `clara start ${id}`);
  const self = context.io.self;
  if (self === undefined) {
    throw fail(
      'AGENT_UNAVAILABLE',
      'This Clara cannot start its own MCP server for the chat.',
      'Run clara start from the clara command itself.',
    );
  }
  const agent = checkAgent(input.agent);
  const claude = agent === 'claude';
  const actor = claude ? CHAT_ACTOR : `agent:${agent}`;
  const name = CHAT_AGENT_NAMES[agent];
  const program = CHAT_PROGRAMS[agent];
  const tools = CHAT_TOOLS[agent];
  const given = { model: checkModel(agent, input.model), effort: checkEffort(agent, input.effort) };
  const session = context.session();
  const local = session.local;
  if (local === undefined) {
    throw fail(
      'NO_RUN',
      'Chats are kept in the board’s local folder, and this board has none here.',
      'Run clara start in a checkout of the board.',
    );
  }
  const call = async <O>(op: Parameters<typeof execute>[0], actor: string, value: unknown) =>
    (await execute(op, session, actor, value)).value as O;
  const by = await context.actor();

  const ticket = (await call<{ ticket: Ticket }>(ticketGet, by, { id })).ticket;
  if (ticket.status === 'done') {
    throw fail(
      'CLAIM_STATUS',
      `${ticket.id} is done.`,
      `Reopen it with \`clara move ${ticket.id} todo\` to work on it again.`,
      { ticket: ticket.id },
    );
  }
  // A ticket's model and effort name Claude models: another agent opens on its own default.
  const model = given.model ?? (claude ? ticket.model : undefined);
  const effort = given.effort ?? (claude ? ticket.effort : undefined);

  // One chat per ticket at a time; a closed one is carried on unless --new says otherwise.
  const { chats } = await call<{ chats: ListedChat[] }>(sessionList, by, {
    ticket: ticket.id,
    limit: 500,
  });
  const open = chats.find((chat) => chat.live);
  if (open !== undefined) {
    throw fail(
      'RUN_ACTIVE',
      `${ticket.id} has a chat open on this machine already, since ${open.started}.`,
      'Go back to that terminal, or close the chat there first.',
      { ticket: ticket.id, chat: open.id },
    );
  }
  // Only Claude Code and Copilot take the session id Clara gives them, so only their chats are
  // carried on, and only by the same agent.
  const resumable = CHAT_RESUMES[agent];
  const last =
    input.new === true || !resumable
      ? undefined
      : chats.find((chat) => chat.ticket === ticket.id && (chat.agent ?? 'claude') === agent);
  const resumes = last?.claude_session !== undefined;

  const root = context.place.root;
  const home = claraHome(context.io.env);
  const { config, agents } = await loadBoard(session.storage);
  const base = config.conductor.base_branch;
  // Under `land_per: epic`, the branch the ticket's work goes into on approval (D-179).
  const epicOf = landingEpic(config.conductor, ticket);
  const target = epicOf === undefined ? undefined : epicBranch(epicOf);
  const branch =
    ticket.branch !== undefined && isRunBranch(ticket.branch, ticket.id)
      ? ticket.branch
      : runBranch(ticket);
  let here = input.here === true;
  const p = context.printer.paint;

  if (input.dry_run === true) {
    const cwd = here ? root : worktreeFolder(home, root, ticket.id);
    // A worktree not made yet will hold what the repository holds.
    const isolated =
      claude && untrustedFiles(home, root, existsSync(cwd) ? cwd : root, CHAT_FILES).length > 0;
    const me = self();
    const args = claude
      ? claudeArgs({
          model,
          effort,
          title: `${ticket.id} ${ticket.title}`,
          session: resumes ? { resume: last?.claude_session as string } : { start: '<new>' },
          folder: join(home, 'chats', '<chat>'),
          mcp: isolated || !projectHasClara(cwd),
          isolated,
          prompt: '<the ticket and its context>',
        })
      : otherChatArgs({
          agent: agent as Exclude<ChatAgent, 'claude'>,
          model,
          effort,
          rules: '<the rules of the chat>',
          prompt: resumes ? undefined : '<the ticket and its context>',
          ...(resumable && { session: resumes ? (last?.claude_session as string) : '<new>' }),
          mcp: {
            command: me.command,
            args: [...me.args, 'mcp'],
            env: { CLARA_ACTOR: actor, CLARA_TICKET: ticket.id, CLARA_SESSION: '<chat>' },
          },
          writable: [],
        });
    const line = [program, ...args].map(shellWord).join(' ');
    if (context.globals.json) {
      context.json({
        ticket: ticket.id,
        agent,
        cwd,
        branch: here ? null : branch,
        command: program,
        args,
      });
    } else {
      context.out([
        `${p.bold(ticket.id)} would open in ${cwd}${here ? '' : `, on ${branch}`}:`,
        `  ${line}`,
        p.dim('Nothing was started.'),
      ]);
    }
    return 0;
  }

  const board = await boardCommands(context);
  const all = everything(board);
  if (board.commands.length > 0) await ensureTrusted(context, board.commands, all);
  // The files of the repository an agent other than Claude Code loads by itself: its chat
  // starts only once a person trusted them, as its runs do (D-112).
  const ownFiles = claude
    ? []
    : (builtInAdapters().find((adapter) => adapter.id === agent)?.projectFiles ?? []);
  const own = untrustedFiles(home, root, root, ownFiles);
  if (own.length > 0) await ensureTrusted(context, own, all);

  // The ticket's worktree, as a run has, or this checkout when asked or when there is no
  // commit to branch from yet.
  let cwd = root;
  let onBranch: string | undefined;
  if (!here) {
    try {
      const opened = await openWorktree({
        root,
        home,
        ticket: { id: ticket.id, title: ticket.title, branch },
        config,
        agents: agents.values(),
        env: context.io.env,
        onSetup: (result) => {
          if (!context.globals.json && !context.globals.quiet) {
            context.out(
              checkLines(
                p,
                { ...result, exit_code: null },
                { shown: 12, label: `setup ${result.name}` },
              ),
            );
          }
        },
      });
      if (!opened.ready) {
        const failed = opened.setup.find((result) => !result.passed);
        throw fail(
          'AGENT_UNAVAILABLE',
          `The setup command ${failed?.name ?? ''} failed in the worktree of ${ticket.id}, so the chat was not opened.`,
          'Fix the setup command in the board settings, or run clara start with --here.',
          { ticket: ticket.id },
        );
      }
      cwd = opened.path;
      onBranch = opened.branch;
      // The worktree holds the base branch, which may hold other files than this checkout.
      const strange = untrustedFiles(home, root, cwd, ownFiles);
      if (strange.length > 0) {
        throw fail(
          'NOT_TRUSTED',
          `The worktree of ${ticket.id} holds files ${name} would load by itself that no one here trusted: ${strange.map((file) => file.name).join(', ')}.`,
          `Read them in ${cwd} with \`clara trust\`, then trust them with \`clara trust --yes\`.`,
          {
            ticket: ticket.id,
            commands: strange.map(({ kind, name, run }) => ({ kind, name, run })),
          },
        );
      }
    } catch (error) {
      if (!isClaraError(error) || error.code !== 'NOT_FOUND') throw error;
      // A repository with no commit on the base branch has nothing to branch from.
      here = true;
      context.out([
        p.yellow(`There is no ${base} to branch from yet, so the chat works in this checkout.`),
      ]);
    }
  }

  // The chat holds the ticket, as an agent's run does.
  const holds = ticket.status === 'in_progress' && ticket.assignee === actor;
  if (
    !holds &&
    (ticket.status === 'todo' || ticket.status === 'backlog' || ticket.status === 'in_progress')
  ) {
    await call(ticketClaim, actor, { id: ticket.id });
  }

  const chat = session.env.ids.event();
  const claudeSession = resumes ? (last?.claude_session as string) : randomUUID();
  await call(sessionBegin, actor, {
    chat,
    role: 'ticket',
    id: ticket.id,
    ...(!claude && { agent }),
    ...(model !== undefined && { model }),
    ...(effort !== undefined && { effort }),
    ...(resumable && { claude_session: claudeSession }),
    cwd,
    ...(onBranch !== undefined && { branch: onBranch }),
    host: hostname(),
    pid: process.pid,
    ...(resumes && { resumes: true }),
  });

  // The chat's own folder: its rules, its settings and, when the project has none, how to
  // start Clara's MCP server.
  const folder = join(home, 'chats', chat);
  mkdirSync(folder, { recursive: true });
  const me = self();
  const hook = (state: string) =>
    [me.command, ...me.args, 'chat-hook', state].map(shellWord).join(' ');
  const rules = chatRules(ticket.id, onBranch, base, tools, target);
  writeFileSync(join(folder, 'rules.md'), `${rules}\n`);
  if (claude) {
    writeFileSync(
      join(folder, 'settings.json'),
      `${JSON.stringify(chatSettings(base, hook, target), null, 2)}\n`,
    );
  }
  // Claude Code loads the repository's own settings and MCP servers only once a person here
  // trusted them; until then the chat starts without them, as a headless run does (D-180).
  const leftOut = claude ? untrustedFiles(home, root, cwd, CHAT_FILES) : [];
  const isolated = leftOut.length > 0;
  const mcp = claude && (isolated || !projectHasClara(cwd));
  if (mcp) {
    writeFileSync(
      join(folder, 'mcp.json'),
      `${JSON.stringify({ mcpServers: { [CLARA_SERVER]: { command: me.command, args: [...me.args, 'mcp'] } } }, null, 2)}\n`,
    );
  }
  const pack = resumes
    ? undefined
    : await call<ContextPack>(ticketContext, actor, { id: ticket.id, budget: CONTEXT_BUDGET });
  // A chat carried on hears what people did on the ticket while it was closed.
  const since =
    resumes && last !== undefined
      ? sinceLastTime(
          [
            ...(
              await call<{ events: Event[] }>(activityList, by, { ticket: ticket.id, limit: 1000 })
            ).events,
          ].reverse(),
          ticket.id,
          last.ended ?? last.seen,
          last.actor,
        )
      : undefined;
  const chatEnv = { CLARA_ACTOR: actor, CLARA_TICKET: ticket.id, CLARA_SESSION: chat };
  const args = claude
    ? claudeArgs({
        model,
        effort,
        title: `${ticket.id} ${ticket.title}`,
        session: resumes ? { resume: claudeSession } : { start: claudeSession },
        folder,
        mcp,
        isolated,
        ...(pack !== undefined && { prompt: chatPrompt(pack, onBranch) }),
        ...(since !== undefined && { prompt: since }),
      })
    : otherChatArgs({
        agent: agent as Exclude<ChatAgent, 'claude'>,
        model,
        effort,
        rules,
        prompt: pack === undefined ? undefined : chatPrompt(pack, onBranch),
        ...(resumable && { session: claudeSession }),
        mcp: { command: me.command, args: [...me.args, 'mcp'], env: chatEnv },
        writable: onBranch === undefined ? [] : (commitFolders(cwd, onBranch) ?? []),
      });

  if (!context.globals.json && !context.globals.quiet) {
    context.out([
      `${p.bold(ticket.id)} opens in ${name}${model === undefined ? '' : ` on ${model}`}${effort === undefined ? '' : `, ${effort} effort`}${resumes ? ', carrying on its last chat' : ''}.`,
      p.dim(`  ${cwd}${onBranch === undefined ? '' : `, branch ${onBranch}`}`),
      ...(isolated
        ? [
            p.yellow(
              `  No one here trusted ${leftOut.map((file) => file.name).join(', ')}, so the chat starts without them.`,
            ),
            p.dim(
              '  It has only Clara’s MCP server. Read them in that folder with `clara trust`, then trust them with `clara trust --yes`.',
            ),
          ]
        : []),
      '',
    ]);
  }

  const env: Record<string, string | undefined> = { ...context.io.env, ...chatEnv };
  // A person works in this chat: it is not a run Clara started (D-157).
  delete env.CLARA_RUN;
  delete env.CLARA_PLAN_RUN;

  const store = chatStore(local);
  const beat = setInterval(() => {
    void store
      .update(chat, (record) => ({ ...record, beat: isoSeconds(session.env.clock.now()) }))
      .catch(() => undefined);
  }, CHAT_BEAT_MS);
  beat.unref?.();

  const started = Date.now();
  let code: number;
  try {
    code = await (context.io.chat ?? spawnChat)({ command: program, args, cwd, env });
  } catch (error) {
    clearInterval(beat);
    await call(sessionEnd, actor, { chat, exit_code: 127 });
    throw fail(
      'AGENT_UNAVAILABLE',
      `${name} could not be started: ${(error as Error).message}`,
      claude
        ? 'Install Claude Code (https://claude.com/claude-code), sign in with `claude`, then run clara start again.'
        : `Install ${name} so that \`${program}\` runs in a terminal, sign in, then run clara start again.`,
    );
  }
  clearInterval(beat);
  await call(sessionEnd, actor, { chat, exit_code: code });

  const now = (await call<{ ticket: Ticket }>(ticketGet, by, { id: ticket.id })).ticket;
  if (context.globals.json) {
    context.json({ chat, ticket: now, exit_code: code });
  } else if (!context.globals.quiet) {
    const open = span(Math.round((Date.now() - started) / 1000));
    context.out([
      '',
      `The chat on ${p.bold(now.id)} closed after ${open}. ${now.id} is ${now.status.replaceAll('_', ' ')}.`,
      p.dim(
        claude
          ? `clara start ${now.id} carries on the same chat.`
          : resumable
            ? `clara start ${now.id} --agent ${agent} carries on the same chat.`
            : `clara start ${now.id} --agent ${agent} opens a new chat on it.`,
      ),
    ]);
  }
  return code === 0 ? 0 : 1;
}

/** Claude Code's arguments for a chat. */
export function claudeArgs(options: {
  model: string | undefined;
  effort: string | undefined;
  title: string;
  session: { start: string } | { resume: string };
  folder: string;
  mcp: boolean;
  /** Leave out the repository's own settings and MCP servers, which no one here trusted. */
  isolated?: boolean;
  prompt?: string;
}): string[] {
  return [
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...(options.effort === undefined ? [] : ['--effort', options.effort]),
    '-n',
    options.title.slice(0, 80),
    ...('resume' in options.session
      ? ['--resume', options.session.resume]
      : ['--session-id', options.session.start]),
    '--append-system-prompt-file',
    join(options.folder, 'rules.md'),
    ...(options.isolated === true ? ['--setting-sources', 'user'] : []),
    '--settings',
    join(options.folder, 'settings.json'),
    ...(options.isolated === true ? ['--strict-mcp-config'] : []),
    ...(options.mcp ? ['--mcp-config', join(options.folder, 'mcp.json')] : []),
    ...(options.prompt === undefined ? [] : ['--', options.prompt]),
  ];
}

/** What Claude Code writes to a hook's standard input: at most this much is read. */
const HOOK_INPUT_BYTES = 64 * 1024;

/** The JSON Claude Code gives the hook, or undefined at a terminal or when it is not JSON. */
async function hookInput(
  context: Context,
): Promise<{ hook_event_name?: unknown; transcript_path?: unknown } | undefined> {
  const streams = context.io.streams?.();
  if (streams === undefined || streams.interactive) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > HOOK_INPUT_BYTES) return undefined;
    chunks.push(bytes);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `clara chat-hook <state>`: what Claude Code's hooks run in a chat `clara start` opened. It
 * changes only the record CLARA_SESSION names, and never fails the hook: a chat must not stop
 * because Clara could not write down what it is doing.
 */
export async function runChatHook(
  context: Context,
  input: Record<string, unknown>,
): Promise<number> {
  const chat = context.io.env.CLARA_SESSION;
  const state = input.state;
  if (chat === undefined || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(chat)) return 0;
  if (state !== 'working' && state !== 'waiting') return 0;
  try {
    const said = await hookInput(context);
    const session = context.session();
    if (session.local === undefined) return 0;
    const at = session.env.clock.now();
    const now = isoSeconds(at);
    const store = chatStore(session.local);
    // At a turn's end Claude Code names the transcript, which holds the tokens used so far.
    const tokens =
      said?.hook_event_name === 'Stop'
        ? await readTranscriptTokens(said.transcript_path, (await store.get(chat))?.claude_session)
        : undefined;
    await store.update(chat, (record) => {
      if (record.state === 'ended') return undefined;
      // Time from the end of a turn, or a question, to whatever comes next is time waiting.
      const waited =
        record.state === 'waiting'
          ? Math.max(0, Math.round((at.getTime() - Date.parse(record.seen)) / 1000))
          : 0;
      return {
        ...record,
        state,
        seen: now,
        ...(waited > 0 && { waited_s: (record.waited_s ?? 0) + waited }),
        ...(tokens !== undefined && Object.keys(tokens).length > 0 && { tokens }),
      };
    });
  } catch {
    // Nothing to tell: the hook's output would land in the chat.
  }
  return 0;
}
