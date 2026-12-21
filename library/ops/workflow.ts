/**
 * The life of a ticket: claim, release, block, answer, comment, checkpoint, complete, the
 * recorded check results, review, and the plain move that the board's drag and drop uses.
 * Every rule here is one of the fifteen in docs/SPEC.md (D2), applied through `rules/`.
 */
import { z } from 'zod';
import {
  CONVERSATIONS_FOLDER,
  conversationNote,
  conversationOf,
  conversationPath,
  type HandIn,
  roundOf,
  withRound,
} from '../brain/conversation.js';
import { LOG_PATH, withLogEntry } from '../brain/wiki.js';
import { redact } from '../conductor/redact.js';
import { fail } from '../errors.js';
import {
  getSection,
  HANDOFF_TITLE,
  parseCriteria,
  setCriteria,
  setSection,
} from '../format/body.js';
import { isAgentActor } from '../model/ids.js';
import { landingChanges } from '../model/landing.js';
import { branchSchema, noteSchema, pullRequestSchema, whySchema } from '../model/schemas.js';
import type { Event, Status, Ticket } from '../model/types.js';
import { STATUSES } from '../model/types.js';
import { isBranchName } from '../model/values.js';
import { checkClaim, HELD_STATUSES } from '../rules/claims.js';
import { mentionsIn } from '../rules/mentions.js';
import { assertAgentMove } from '../rules/moves.js';
import { checkApproval, checkChangesRequest, judgeRun } from '../rules/review.js';
import {
  authorOf,
  checkWip,
  history,
  idIn,
  requireHolder,
  textIn,
  ticketResult,
  wrongStatus,
} from './common.js';
import { defineOperation } from './define.js';
import type { Transaction } from './tx.js';

const PEOPLE_AND_AGENTS = ['person', 'agent'] as const;
const EVERY_DOOR = ['cli', 'mcp', 'rest', 'sdk'] as const;
const NO_MCP = ['cli', 'rest', 'sdk'] as const;

/** A git commit as `git rev-parse HEAD` prints it, or abbreviated. */
export const commitIn = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{7,64}$/i, 'must be a commit hash')
  .transform((commit) => commit.toLowerCase());

const shortText = noteSchema.trim().min(1, 'must not be empty');

// -----------------------------------------------------------------------------------------
// Shared steps
// -----------------------------------------------------------------------------------------

/** Clears what only means something in one status, and stamps what entering one means. */
function enter(ticket: Ticket, to: Status, ts: string): Ticket {
  const next: Ticket = { ...ticket, status: to };
  if (to !== 'blocked') {
    delete next.blocked_reason;
    delete next.blocked_question;
  }
  if (to === 'done') next.completed = ts;
  else delete next.completed;
  if (to === 'in_progress' && next.started === undefined) next.started = ts;
  return next;
}

function claim(tx: Transaction, ticket: Ticket): Ticket {
  const { warnings } = checkClaim(tx.config, tx.liveTickets(), tx.lookup, ticket, tx.actor);
  for (const warning of warnings) tx.warn(warning);
  const next = tx.saveTicket({ ...enter(ticket, 'in_progress', tx.ts), assignee: tx.actor });
  tx.emit('claimed', {
    ticket: ticket.id,
    data: { from: ticket.status, to: 'in_progress', assignee: tx.actor },
  });
  return next;
}

/** Clears the assignee and returns started work to todo. Shared with `doctor.fix`. */
export function release(tx: Transaction, ticket: Ticket, note?: string): Ticket {
  const held = ticket.status === 'in_progress' || ticket.status === 'blocked';
  const next: Ticket = held ? enter(ticket, 'todo', tx.ts) : { ...ticket };
  delete next.assignee;
  tx.saveTicket(next);
  const data: Record<string, unknown> = held ? { from: ticket.status, to: 'todo' } : {};
  data.assignee = null;
  if (ticket.assignee !== undefined) data.was = ticket.assignee;
  if (note !== undefined) data.note = note;
  tx.emit('released', { ticket: ticket.id, data });
  return next;
}

async function approve(tx: Transaction, ticket: Ticket, note?: string): Promise<Ticket> {
  const author = authorOf(await history(tx), ticket.id);
  const input = { config: tx.config, ticket, actor: tx.actor };
  const { self } = checkApproval(author === undefined ? input : { ...input, author });
  const next = tx.saveTicket(enter(ticket, 'done', tx.ts));
  const data: Record<string, unknown> = { from: 'in_review', to: 'done' };
  if (self) {
    data.self = true;
    tx.warn(`You approved your own work on ${ticket.id}. The log records it as a self-approval.`);
  }
  if (note !== undefined) data.note = note;
  tx.emit('approved', { ticket: ticket.id, data });
  return next;
}

// -----------------------------------------------------------------------------------------
// Claim and release
// -----------------------------------------------------------------------------------------

export const ticketClaim = defineOperation({
  name: 'ticket.claim',
  title: 'Claim a ticket',
  description:
    'Takes a ticket and starts it in one step: sets you as the assignee and moves it to in_progress. Refused when someone else holds it, a dependency is not done, a WIP limit is reached, or (for agents) it is still in the backlog. Of two claims at the same moment, exactly one succeeds.',
  input: z.strictObject({ id: idIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    return { ticket: claim(tx, tx.ticket(input.id)) };
  },
});

export const ticketRelease = defineOperation({
  name: 'ticket.release',
  title: 'Release a ticket',
  description:
    'Gives a ticket back: clears the assignee and, if it was started, returns it to todo so someone else can claim it. Agents can only release what they hold.',
  input: z.strictObject({ id: idIn, note: shortText.optional() }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (ticket.status === 'in_review' || ticket.status === 'done') {
      wrongStatus(
        'MOVE_NOT_ALLOWED',
        ticket,
        'only work that is assigned or in progress can be released',
        ticket.status === 'in_review'
          ? 'Work in review is accepted with `clara approve` or sent back with `clara request-changes`.'
          : 'A person can reopen it by moving it back to todo.',
      );
    }
    if (tx.isAgent && ticket.assignee !== tx.actor) requireHolder(tx, ticket);
    if (ticket.assignee === undefined) return { ticket };
    return { ticket: release(tx, ticket, input.note) };
  },
});

// -----------------------------------------------------------------------------------------
// Block and answer
// -----------------------------------------------------------------------------------------

export const ticketBlock = defineOperation({
  name: 'ticket.block',
  title: 'Block a ticket on a question',
  description:
    'Stops work on a ticket in progress until someone answers one question. Records the reason and the question, moves it to blocked, and puts it in the "needs you" list.',
  input: z.strictObject({ id: idIn, reason: shortText, question: shortText }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    requireHolder(tx, ticket);
    if (ticket.status !== 'in_progress') {
      wrongStatus(
        'BLOCK_STATUS',
        ticket,
        'only a ticket in progress can be blocked',
        ticket.status === 'blocked'
          ? 'It is blocked already. Add to the question with `clara comment`.'
          : `Claim it first with \`clara claim ${ticket.id}\`.`,
      );
    }
    const next = tx.saveTicket({
      ...enter(ticket, 'blocked', tx.ts),
      blocked_reason: input.reason,
      blocked_question: input.question,
    });
    tx.emit('blocked', {
      ticket: ticket.id,
      data: { from: 'in_progress', to: 'blocked', reason: input.reason, question: input.question },
    });
    return { ticket: next };
  },
});

export const ticketAnswer = defineOperation({
  name: 'ticket.answer',
  title: 'Answer a blocked ticket',
  description:
    'Answers the question a blocked ticket asks and resumes it: the answer goes on the timeline and the ticket returns to in_progress with the same holder.',
  input: z.strictObject({ id: idIn, answer: textIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (ticket.status !== 'blocked') {
      wrongStatus(
        'ANSWER_STATUS',
        ticket,
        'only a blocked ticket has a question to answer',
        'To add to the discussion, use `clara comment`.',
      );
    }
    checkWip(tx, ticket, 'in_progress');
    const next = tx.saveTicket(enter(ticket, 'in_progress', tx.ts));
    const data: Record<string, unknown> = {
      from: 'blocked',
      to: 'in_progress',
      answer: input.answer,
    };
    if (ticket.blocked_question !== undefined) data.question = ticket.blocked_question;
    tx.emit('answered', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Comment and checkpoint
// -----------------------------------------------------------------------------------------

export const ticketComment = defineOperation({
  name: 'ticket.comment',
  title: 'Comment on a ticket',
  description:
    'Adds a comment to the ticket\'s timeline. Mentioning @name puts the ticket in that person\'s "needs you" list until they act on it.',
  input: z.strictObject({ id: idIn, text: textIn }),
  output: ticketResult.extend({ mentions: z.array(z.string()) }),
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const mentioned = mentionsIn(input.text);
    const data: Record<string, unknown> = { text: input.text };
    if (mentioned.length > 0) data.mentions = mentioned;
    const unknown = mentioned.filter(
      (name) => !isAgentActor(name) && !tx.eligiblePeople.includes(name),
    );
    if (unknown.length > 0) {
      tx.warn(`${unknown.map((name) => `@${name}`).join(', ')} is not in config.json's people.`);
    }
    tx.emit('commented', { ticket: ticket.id, data });
    return { ticket, mentions: mentioned };
  },
});

export const ticketCheckpoint = defineOperation({
  name: 'ticket.checkpoint',
  title: 'Save a handoff',
  description:
    "Rewrites the ticket's Handoff section so a fresh session, or someone else, can carry on: what is done, what is next, what to watch out for. Can tick acceptance criteria by number, starting at 1.",
  input: z.strictObject({
    id: idIn,
    handoff: textIn.optional(),
    done: z.array(z.number().int().min(1).max(1000)).max(100).default([]),
    undone: z.array(z.number().int().min(1).max(1000)).max(100).default([]),
  }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    requireHolder(tx, ticket);
    let body = ticket.body;
    if (input.handoff !== undefined) body = setSection(body, HANDOFF_TITLE, input.handoff);
    const changes = new Map<number, boolean>();
    for (const n of input.undone) changes.set(n - 1, false);
    for (const n of input.done) changes.set(n - 1, true);
    if (changes.size > 0) {
      const ticked = setCriteria(body, changes);
      if (ticked === undefined) {
        const count = parseCriteria(body).length;
        throw fail(
          'INVALID_INPUT',
          `${ticket.id} has ${count} acceptance ${count === 1 ? 'criterion' : 'criteria'}; there is no number ${Math.max(...changes.keys()) + 1}.`,
          `\`clara show ${ticket.id}\` lists them, numbered from 1.`,
          { ticket: ticket.id, criteria: count },
        );
      }
      body = ticked;
    }
    if (body === ticket.body) return { ticket };
    const next = tx.saveTicket({ ...ticket, body });
    const data: Record<string, unknown> = {};
    if (input.handoff !== undefined && getSection(ticket.body, HANDOFF_TITLE) !== input.handoff) {
      data.handoff = true;
    }
    if (input.done.length > 0) data.ticked = input.done;
    if (input.undone.length > 0) data.unticked = input.undone;
    tx.emit('checkpointed', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Complete and verify
// -----------------------------------------------------------------------------------------

/** The newest recorded check run for a ticket. */
/** The most paths a hand-in records: enough to say where the work was, short of a whole tree. */
export const MOST_TOUCHED = 300;

/**
 * The paths a branch changed since it left the base branch, read from the checkout when there
 * is one (D-119). Empty when there is no checkout here, or it does not have the branch.
 */
async function touchedFiles(
  tx: Transaction,
  ticket: Pick<Ticket, 'epic'>,
  branch: string | undefined,
): Promise<string[]> {
  if (tx.repo === undefined || branch === undefined || !isBranchName(branch)) return [];
  const changes = await landingChanges(tx.repo, tx.config.conductor, ticket, branch, 0);
  return (changes?.files ?? []).slice(0, MOST_TOUCHED).map((file) => file.path);
}

function latestVerification(events: readonly Event[], id: string): Event | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i] as Event;
    if (event.ticket === id && event.kind === 'verified') return event;
  }
  return undefined;
}

export const ticketComplete = defineOperation({
  name: 'ticket.complete',
  title: 'Send a ticket to review',
  description:
    'Finishes work on a ticket in progress: records a summary of what was done and moves it to in_review. When the board has checks, the newest recorded run must have run every one of them on the commit given, and each must have passed, or it is refused with a hint to run `clara verify`.',
  input: z.strictObject({
    id: idIn,
    summary: textIn,
    commit: commitIn.optional(),
    branch: branchSchema.optional(),
    pr: pullRequestSchema.optional(),
  }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  async run(tx, input) {
    const ticket = tx.ticket(input.id);
    requireHolder(tx, ticket);
    if (ticket.status !== 'in_progress') {
      wrongStatus(
        'COMPLETE_STATUS',
        ticket,
        'only a ticket in progress can be sent to review',
        ticket.status === 'blocked'
          ? 'It is waiting for an answer. Once answered it is in progress again.'
          : ticket.status === 'in_review'
            ? 'It is in review already.'
            : `Claim it first with \`clara claim ${ticket.id}\`.`,
      );
    }
    if (tx.config.checks.length > 0) {
      const run = latestVerification(await history(tx), ticket.id);
      const commit = run?.data?.commit;
      const { passed, missing } = judgeRun(run?.data, tx.config.checks);
      if (input.commit === undefined || run === undefined || commit !== input.commit || !passed) {
        throw fail(
          'COMPLETE_UNVERIFIED',
          input.commit === undefined
            ? `${ticket.id} cannot go to review without the commit its checks ran on.`
            : run === undefined
              ? `The checks have not been run for ${ticket.id}.`
              : commit !== input.commit
                ? `The checks for ${ticket.id} ran on ${String(commit).slice(0, 12)}, not on ${input.commit.slice(0, 12)}.`
                : missing.length > 0
                  ? `The checks for ${ticket.id} on ${input.commit.slice(0, 12)} did not include ${missing.join(', ')}.`
                  : `The checks for ${ticket.id} failed on ${input.commit.slice(0, 12)}.`,
          `Run \`clara verify ${ticket.id}\` on the commit you are handing in, then complete again.`,
          { ticket: ticket.id, commit: input.commit ?? null, verified: commit ?? null, passed },
        );
      }
    }
    const next: Ticket = { ...enter(ticket, 'in_review', tx.ts) };
    if (input.branch !== undefined) next.branch = input.branch;
    if (input.pr !== undefined) next.pr = input.pr;
    if (next.assignee === undefined) next.assignee = tx.actor;
    tx.saveTicket(next);
    const criteria = parseCriteria(ticket.body);
    const open = criteria.filter((criterion) => !criterion.done).length;
    if (open > 0) {
      tx.warn(`${open} of ${criteria.length} acceptance criteria on ${ticket.id} are not ticked.`);
    }
    const data: Record<string, unknown> = {
      from: 'in_progress',
      to: 'in_review',
      summary: input.summary,
    };
    if (input.commit !== undefined) data.commit = input.commit;
    // What approving lands is what was handed in, whatever the ticket names later.
    if (next.branch !== undefined) data.branch = next.branch;
    if (input.pr !== undefined) data.pr = input.pr;
    // Which files the work touched, so the work that builds on it knows where to look.
    const files = await touchedFiles(tx, next, next.branch);
    if (files.length > 0) data.files = files;
    // Before the event: the round it writes is what happened since the last hand-in.
    await remember(tx, next, input, files, parseCriteria(next.body));
    tx.emit('completed', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

/**
 * Leaves the chat's story in the brain (D-171): a note in `conversations/` the first time the
 * ticket is handed in, a new round on it each time after, and a line in `log.md`. Off when the
 * board's config says `brain.remember: false`.
 */
async function remember(
  tx: Transaction,
  ticket: Ticket,
  input: { summary: string; commit?: string; pr?: string },
  files: string[],
  criteria: { text: string; done: boolean }[],
): Promise<void> {
  if (tx.config.brain?.remember === false) return;
  const events = await history(tx);
  const round = roundOf(events, ticket.id);
  const hand: HandIn = {
    id: ticket.id,
    title: ticket.title,
    ...(ticket.epic === undefined ? {} : { epic: ticket.epic }),
    by: tx.actor,
    day: tx.today,
    ended: tx.ts,
    summary: input.summary,
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    ...(ticket.branch === undefined ? {} : { branch: ticket.branch }),
    ...(input.pr === undefined ? {} : { pr: input.pr }),
    files,
    criteria,
    ...round,
  };
  const listed = (await tx.storage.list(CONVERSATIONS_FOLDER)).map((entry) => entry.path);
  const found = conversationOf(listed, ticket.id);
  const current = found === undefined ? null : await tx.storage.read(found);
  const path = found ?? conversationPath(tx.today, ticket.id, ticket.title);
  tx.writeFile(
    path,
    current === null ? conversationNote(hand) : withRound(current.content, hand),
    current?.tag ?? null,
  );
  const log = await tx.storage.read(LOG_PATH);
  tx.writeFile(
    LOG_PATH,
    withLogEntry(
      log?.content,
      tx.today,
      'conversation',
      `${ticket.id} ${ticket.title}`,
      tx.config.name,
    ),
    log?.tag ?? null,
  );
}

const checkResult = z.strictObject({
  name: z.string().min(1).max(100),
  passed: z.boolean(),
  exit_code: z.number().int().nullable(),
  duration_ms: z.number().int().min(0),
  /** The last lines of output, for the timeline. Never the whole log. */
  tail: z.string().max(4000).default(''),
});

/**
 * What `clara verify` saw when it ran the board's checks. Not a door of its own: an agent
 * that could write `passed: true` itself would not need to pass anything. The verify runner
 * in the library calls it after running the checks.
 */
export const verifyRecord = defineOperation({
  name: 'verify.record',
  title: 'Record check results',
  description: "Records the results of running the board's checks on one commit of a ticket.",
  input: z.strictObject({
    id: idIn,
    commit: commitIn,
    // A run that checked nothing proves nothing, so it cannot count as passing.
    results: z.array(checkResult).min(1, 'must hold at least one result').max(50),
  }),
  output: ticketResult.extend({ passed: z.boolean() }),
  callers: PEOPLE_AND_AGENTS,
  doors: [],
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const passed = input.results.every((result) => result.passed);
    // The log is committed and pushed (D15: secrets never enter the repo). A passing check's
    // output tells a reader nothing the tick does not, so none is kept; a failing one keeps
    // its end with every secret of a known shape hidden, whoever ran it.
    const results = input.results.map((result) => ({
      ...result,
      tail: result.passed ? '' : redact(result.tail),
    }));
    tx.emit('verified', { ticket: ticket.id, data: { commit: input.commit, passed, results } });
    return { ticket, passed };
  },
});

// -----------------------------------------------------------------------------------------
// Review
// -----------------------------------------------------------------------------------------

export const ticketApprove = defineOperation({
  name: 'ticket.approve',
  title: 'Approve work in review',
  description:
    'Accepts a ticket in review and moves it to done. A person may approve in any review mode. An agent may only in `agent` mode, as the named reviewer, and never its own work.',
  input: z.strictObject({ id: idIn, note: shortText.optional() }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  async run(tx, input) {
    return { ticket: await approve(tx, tx.ticket(input.id), input.note) };
  },
});

export const ticketRequestChanges = defineOperation({
  name: 'ticket.request_changes',
  title: 'Send work back for changes',
  description:
    'Returns a ticket in review to in_progress with a note on what to change. The holder keeps it.',
  input: z.strictObject({ id: idIn, note: textIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  async run(tx, input) {
    const ticket = tx.ticket(input.id);
    const author = authorOf(await history(tx), ticket.id);
    const check = { config: tx.config, ticket, actor: tx.actor };
    checkChangesRequest(author === undefined ? check : { ...check, author });
    const next = tx.saveTicket(enter(ticket, 'in_progress', tx.ts));
    tx.emit('changes_requested', {
      ticket: ticket.id,
      data: { from: 'in_review', to: 'in_progress', note: input.note },
    });
    return { ticket: next };
  },
});

export const ticketReject = defineOperation({
  name: 'ticket.reject',
  title: 'Reject work in review',
  description:
    'Turns down the work in review: the ticket goes back to todo with nobody on it, and the note says why.',
  input: z.strictObject({ id: idIn, note: textIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (ticket.status !== 'in_review') {
      throw fail(
        'APPROVE_STATUS',
        `${ticket.id} is ${ticket.status}, not in review.`,
        'Only work in review can be rejected.',
        { ticket: ticket.id, status: ticket.status },
      );
    }
    const next = enter(ticket, 'todo', tx.ts);
    delete next.assignee;
    tx.saveTicket(next);
    const data: Record<string, unknown> = {
      from: 'in_review',
      to: 'todo',
      assignee: null,
      note: input.note,
    };
    if (ticket.assignee !== undefined) data.was = ticket.assignee;
    tx.emit('rejected', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Move
// -----------------------------------------------------------------------------------------

function agentMove(tx: Transaction, ticket: Ticket, to: Status, why?: string): Ticket {
  assertAgentMove(ticket.id, ticket.status, to);
  const from = ticket.status;
  if (from === 'todo' && to === 'in_progress') return claim(tx, ticket);
  if (to === 'in_review' || to === 'blocked') {
    throw fail(
      'MOVE_NOT_ALLOWED',
      `An agent moves ${ticket.id} to ${to} with \`clara ${to === 'in_review' ? 'complete' : 'block'}\`, not a plain move.`,
      to === 'in_review'
        ? 'Completing records the summary and checks that review needs.'
        : 'Blocking records the reason and the question someone has to answer.',
      { ticket: ticket.id, from, to },
    );
  }
  if (HELD_STATUSES.includes(from)) requireHolder(tx, ticket);
  if (to === 'todo' && from !== 'backlog') return release(tx, ticket);
  if (to === 'in_progress') checkWip(tx, ticket, to);
  const next = tx.saveTicket(enter(ticket, to, tx.ts));
  tx.emit('moved', { ticket: ticket.id, data: { from, to, ...(why !== undefined && { why }) } });
  return next;
}

async function personMove(
  tx: Transaction,
  ticket: Ticket,
  to: Status,
  why?: string,
): Promise<Ticket> {
  const from = ticket.status;
  if (from === 'in_review' && to === 'done') return approve(tx, ticket);
  checkWip(tx, ticket, to);
  const next = enter(ticket, to, tx.ts);
  const data: Record<string, unknown> = { from, to };
  if (why !== undefined) data.why = why;
  if (HELD_STATUSES.includes(to) && next.assignee === undefined && ticket.type !== 'epic') {
    next.assignee = tx.actor;
    data.assignee = tx.actor;
  }
  if (to === 'blocked') {
    tx.warn(`${ticket.id} is blocked without a question. \`clara block\` records one.`);
  }
  tx.saveTicket(next);
  tx.emit('moved', { ticket: ticket.id, data });
  return next;
}

export const ticketMove = defineOperation({
  name: 'ticket.move',
  title: 'Move a ticket',
  description:
    "Changes a ticket's status. People may make any move. Agents follow the table in docs/SPEC.md (D2): a move to in_progress claims, a move back to todo releases, and review is reached only through complete.",
  input: z.strictObject({ id: idIn, to: z.enum(STATUSES), why: whySchema.optional() }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  async run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (ticket.status === input.to) return { ticket };
    const next = tx.isAgent
      ? agentMove(tx, ticket, input.to, input.why)
      : await personMove(tx, ticket, input.to, input.why);
    return { ticket: next };
  },
});
