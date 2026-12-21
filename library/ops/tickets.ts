/**
 * Tickets as records: create, read, list, edit, link, order, archive. The lifecycle (claim,
 * block, complete, review) is in `workflow.ts`.
 */
import { z } from 'zod';
import { fail } from '../errors.js';
import {
  addCriteria,
  getSection,
  HANDOFF_TITLE,
  isRaw,
  ORIGINAL_TITLE,
  originalSection,
  parseCriteria,
  preamble,
  setPreamble,
  setSection,
} from '../format/body.js';
import { activeSprintOf } from '../model/board.js';
import { isAgentActor, ticketNumber } from '../model/ids.js';
import {
  assigneeSchema,
  branchSchema,
  dateSchema,
  effortSchema,
  labelSchema,
  modelSchema,
  pointsSchema,
  pullRequestSchema,
  repoSchema,
  slugSchema,
  titleSchema,
  whySchema,
} from '../model/schemas.js';
import type { Ticket } from '../model/types.js';
import { PRIORITIES, STATUSES, TICKET_TYPES } from '../model/types.js';
import { unique } from '../model/values.js';
import { listTickets } from '../query/tickets.js';
import { holderOf } from '../rules/claims.js';
import {
  dependents,
  findDependencyCycle,
  findParentCycle,
  unmetDependencies,
} from '../rules/deps.js';
import { epicChildren, epicProgress } from '../rules/epics.js';
import { compareRank, lastRank, rankAfter, rankBetween, spacedRanks } from '../rules/rank.js';
import { readyTickets } from '../rules/ready.js';
import { codeOf } from '../rules/sync.js';
import {
  checkWip,
  history,
  idIn,
  poolOf,
  requireHolder,
  sprintIn,
  ticketOut,
  ticketResult,
} from './common.js';
import { defineOperation } from './define.js';
import { readTemplate, templateIn } from './templates.js';
import type { Transaction } from './tx.js';

const PEOPLE_AND_AGENTS = ['person', 'agent'] as const;
const EVERY_DOOR = ['cli', 'mcp', 'rest', 'sdk'] as const;
const NO_MCP = ['cli', 'rest', 'sdk'] as const;

const descriptionIn = z.string().max(100_000, 'must be at most 100000 characters');
const criterionIn = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(500, 'must be at most 500 characters');

// -----------------------------------------------------------------------------------------
// Checks on the fields that point at other records
// -----------------------------------------------------------------------------------------

function epicFor(tx: Transaction, ticket: Pick<Ticket, 'id' | 'type'>, input: string): string {
  const epic = tx.ticket(input);
  if (epic.type !== 'epic') {
    throw fail(
      'INVALID_INPUT',
      `${epic.id} is a ${epic.type}, not an epic.`,
      'Point `epic` at a ticket of type epic. `clara list type:epic` lists them.',
      { epic: epic.id },
    );
  }
  if (ticket.type === 'epic') {
    throw fail(
      'INVALID_INPUT',
      `${ticket.id} is an epic, and an epic cannot belong to another epic.`,
      'Use `parent` to nest work, or turn it into a story.',
    );
  }
  return epic.id;
}

function parentFor(tx: Transaction, id: string, input: string): string {
  const parent = tx.anyTicket(input).id;
  const loop = parent === id ? [id, id] : findParentCycle(id, parent, tx.lookup);
  if (loop) {
    throw fail(
      'HIERARCHY_CYCLE',
      `${id} cannot sit under ${parent}: that makes a loop, ${loop.join(' > ')}.`,
      'Choose a parent that is not inside this ticket.',
      { loop },
    );
  }
  return parent;
}

function sprintFor(tx: Transaction, input: string): string {
  const sprint = tx.sprint(input);
  if (sprint.status === 'closed') {
    throw fail(
      'SPRINT_STATUS',
      `${sprint.id} is closed; work cannot be added to it.`,
      'Add it to the active or a planned sprint. `clara sprint list` shows them.',
      { sprint: sprint.id, status: sprint.status },
    );
  }
  return sprint.id;
}

function releaseFor(tx: Transaction, name: string): string {
  if (tx.releases().has(name)) return name;
  throw fail(
    'NOT_FOUND',
    `There is no release ${name}.`,
    `Create it with \`clara release create ${name}\`, or pick one from \`clara release list\`.`,
    { release: name },
  );
}

function dependenciesFor(tx: Transaction, id: string, inputs: readonly string[]): string[] {
  const ids = unique(inputs.map((input) => tx.anyTicket(input).id));
  if (ids.includes(id)) {
    throw fail('DEPENDENCY_CYCLE', `${id} cannot depend on itself.`, 'Remove it from the list.', {
      loop: [id, id],
    });
  }
  const loop = findDependencyCycle(id, ids, tx.lookup);
  if (loop) {
    throw fail(
      'DEPENDENCY_CYCLE',
      `That makes a loop: ${loop.join(' > ')}.`,
      'Remove one of those dependencies first. Work that waits on itself never starts.',
      { loop },
    );
  }
  return ids;
}

/**
 * Spreads tickets out again, in the order given, when two neighbours leave no room between
 * them. Only the files whose rank changes are written.
 */
function respace(tx: Transaction, ordered: readonly Ticket[]): Ticket[] {
  const ranks = spacedRanks(ordered.length);
  return ordered.map((ticket, index) => {
    const rank = ranks[index] as string;
    return ticket.rank === rank ? ticket : tx.saveTicket({ ...ticket, rank });
  });
}

/** A rank after every live ticket, respacing the ranks first when there is no room left. */
export function rankAtEnd(tx: Transaction): string {
  const live = [...tx.liveTickets().values()];
  const after = rankAfter(lastRank(live));
  if (after !== undefined) return after;
  const spaced = respace(tx, live.sort(compareRank));
  return rankAfter(spaced.at(-1)?.rank) as string;
}

// -----------------------------------------------------------------------------------------
// Create
// -----------------------------------------------------------------------------------------

export const ticketCreate = defineOperation({
  name: 'ticket.create',
  title: 'Create a ticket',
  description:
    'Adds a ticket with the next free id. People create in todo by default, agents in the backlog, where a person decides when it is ready. A ticket template gives it a starting type, priority, labels and body; what is given here wins.',
  input: z.strictObject({
    title: titleSchema,
    template: templateIn.optional(),
    // No defaults here: a type or priority left out comes from the template, if there is one.
    type: z.enum(TICKET_TYPES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    status: z.enum(['backlog', 'todo']).optional(),
    points: pointsSchema.optional(),
    estimate_minutes: z.number().int().min(1).max(1000000).optional(),
    assignee: assigneeSchema.optional(),
    labels: z.array(labelSchema).max(50).default([]),
    epic: idIn.optional(),
    parent: idIn.optional(),
    sprint: sprintIn.optional(),
    release: slugSchema.optional(),
    depends_on: z.array(idIn).max(100).default([]),
    due: dateSchema.optional(),
    model: modelSchema.optional(),
    effort: effortSchema.optional(),
    repos: z
      .array(repoSchema)
      .max(20)
      .optional()
      .describe('The repositories its work is in, by name such as acme/api or https address.'),
    description: descriptionIn.default(''),
    criteria: z.array(criterionIn).max(100).default([]),
  }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  async run(tx, input) {
    const template =
      input.template === undefined ? undefined : await readTemplate(tx, input.template);
    const id = await tx.nextTicketId();
    const description = input.description.trim();
    // A description given replaces the template's opening text and keeps its sections, such
    // as the steps to reproduce a bug; criteria given join the template's own.
    const body =
      template === undefined
        ? description
        : description === ''
          ? template.body
          : setPreamble(template.body, description);
    const ticket: Ticket = {
      id,
      title: input.title,
      type: input.type ?? template?.type ?? 'task',
      status: input.status ?? (tx.isAgent ? 'backlog' : 'todo'),
      priority: input.priority ?? template?.priority ?? 'p2',
      labels: unique([...(template?.labels ?? []), ...input.labels]),
      depends_on: dependenciesFor(tx, id, input.depends_on),
      links: { relates: [], duplicates: [] },
      rank: rankAtEnd(tx),
      created: tx.ts,
      updated: tx.ts,
      body: addCriteria(body, input.criteria),
    };
    const points = input.points ?? template?.points;
    const epic = input.epic ?? template?.epic;
    const release = input.release ?? template?.release;
    if (points !== undefined) ticket.points = points;
    if (input.estimate_minutes !== undefined) ticket.estimate_minutes = input.estimate_minutes;
    if (input.assignee !== undefined) ticket.assignee = input.assignee;
    if (epic !== undefined) ticket.epic = epicFor(tx, ticket, epic);
    if (input.parent !== undefined) ticket.parent = parentFor(tx, id, input.parent);
    if (input.sprint !== undefined) ticket.sprint = sprintFor(tx, input.sprint);
    if (release !== undefined) ticket.release = releaseFor(tx, release);
    if (input.due !== undefined) ticket.due = input.due;
    if (input.model !== undefined) ticket.model = input.model;
    if (input.effort !== undefined) ticket.effort = input.effort;
    if (input.repos !== undefined && input.repos.length > 0) ticket.repos = unique(input.repos);
    checkWip(tx, { ...ticket, status: 'backlog' }, ticket.status);

    tx.saveTicket(ticket);
    const data: Record<string, unknown> = {
      title: ticket.title,
      type: ticket.type,
      status: ticket.status,
      priority: ticket.priority,
    };
    if (ticket.assignee !== undefined) data.assignee = ticket.assignee;
    if (ticket.sprint !== undefined) data.sprint = ticket.sprint;
    if (ticket.points !== undefined) data.points = ticket.points;
    if (ticket.epic !== undefined) data.epic = ticket.epic;
    if (template !== undefined) data.template = template.name;
    tx.emit('created', { ticket: id, data });
    return { ticket };
  },
});

// -----------------------------------------------------------------------------------------
// Read
// -----------------------------------------------------------------------------------------

export const ticketGet = defineOperation({
  name: 'ticket.get',
  title: 'Show a ticket',
  description:
    'One ticket, live or archived, with what it waits for, what waits for it, its acceptance criteria, the commits and branches `clara sync` linked to it and, for an epic, its progress.',
  input: z.strictObject({ id: idIn }),
  output: z.object({
    ticket: ticketOut,
    archived: z.boolean(),
    waiting_for: z.array(z.string()),
    blocks: z.array(z.string()),
    criteria: z.array(z.object({ text: z.string(), done: z.boolean() })),
    progress: z
      .object({
        total: z.number(),
        done: z.number(),
        points: z.number(),
        points_done: z.number(),
        percent: z.number(),
      })
      .optional(),
    /** The code `clara sync` linked to the ticket (D12). */
    code: z.object({
      commits: z.array(
        z.object({ sha: z.string(), subject: z.string(), at: z.string(), author: z.string() }),
      ),
      commit_count: z.number(),
      branches: z.array(z.string()),
    }),
  }),
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: true,
  async run(tx, input) {
    const ticket = tx.anyTicket(input.id);
    const live = tx.liveTickets();
    const result = {
      ticket,
      archived: tx.isArchived(ticket.id),
      waiting_for: unmetDependencies(ticket, tx.lookup),
      blocks: dependents(ticket.id, live.values()).map((other) => other.id),
      criteria: parseCriteria(ticket.body),
      code: codeOf(await history(tx), ticket.id),
    };
    return ticket.type === 'epic'
      ? { ...result, progress: epicProgress(epicChildren(ticket.id, live.values())) }
      : result;
  },
});

export const ticketList = defineOperation({
  name: 'ticket.list',
  title: 'List tickets',
  description:
    'Tickets that match a query (see docs/QUERY.md), in the order it asks for. Without a query, every live ticket by priority and rank.',
  input: z.strictObject({
    query: z.string().default(''),
    archived: z.boolean().default(false),
  }),
  output: z.object({
    tickets: z.array(ticketOut),
    count: z.number(),
    /** For each listed ticket that waits for unfinished work, the tickets it waits for. */
    waiting: z.record(z.string(), z.array(z.string())),
  }),
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: true,
  run(tx, input) {
    tx.warnUnreadable(input.archived);
    return listTickets(input.query, poolOf(tx), input.archived);
  },
});

export const ticketNext = defineOperation({
  name: 'ticket.next',
  title: 'Find the next ticket to work on',
  description:
    'The best ready ticket for whoever asks: in todo, every dependency done, free or already theirs; the active sprint first, then priority, then rank. It does not claim it. `raw` counts the tickets written by hand that nobody has refined yet.',
  input: z.strictObject({ limit: z.number().int().min(1).max(50).default(1) }),
  output: z.object({ tickets: z.array(ticketOut), ready: z.number(), raw: z.number() }),
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: true,
  run(tx, input) {
    tx.warnUnreadable();
    const ready = readyTickets(tx.liveTickets().values(), tx.lookup, {
      asker: tx.actor,
      activeSprint: activeSprintOf(tx.sprints().values())?.id,
    });
    const raw = [...tx.liveTickets().values()].filter(isRaw).length;
    return { tickets: ready.slice(0, input.limit), ready: ready.length, raw };
  },
});

// -----------------------------------------------------------------------------------------
// Edit
// -----------------------------------------------------------------------------------------

/** The fields whose old and new values an edit records (D-161). */
const REMEMBERED = [
  'title',
  'type',
  'priority',
  'points',
  'estimate_minutes',
  'sprint',
  'epic',
  'release',
  'due',
  'model',
  'effort',
] as const;

const FIELDS = [
  'title',
  'type',
  'priority',
  'points',
  'estimate_minutes',
  'labels',
  'epic',
  'parent',
  'sprint',
  'release',
  'due',
  'branch',
  'pr',
  'model',
  'effort',
  'repos',
  'body',
] as const;

/**
 * An agent names the branch or pull request only of a ticket it holds: those say what approving
 * lands, so another agent's ticket, or work already in review, is left to a person.
 */
function agentMayPoint(
  tx: Transaction,
  ticket: Ticket,
  input: { branch?: string | null | undefined; pr?: string | null | undefined },
): void {
  const what =
    input.branch !== undefined && input.pr !== undefined
      ? 'branch and pull request'
      : input.branch !== undefined
        ? 'branch'
        : 'pull request';
  if (holderOf(ticket) !== tx.actor) {
    throw fail(
      'NOT_HOLDER',
      `${tx.actor} does not hold ${ticket.id}, so it cannot change the ${what} approving it lands.`,
      `Comment on it instead with \`clara comment ${ticket.id}\`, and a person changes it.`,
      { ticket: ticket.id, holder: holderOf(ticket) ?? null },
    );
  }
  if (ticket.status === 'in_review') {
    throw fail(
      'PERSON_ONLY',
      `${ticket.id} is in review, so only a person changes the ${what} approving it lands.`,
      `Comment on it instead with \`clara comment ${ticket.id}\`. If the work changes, the review sends it back.`,
      { ticket: ticket.id },
    );
  }
}

/**
 * An agent rewrites the body of a ticket nobody holds, or of one it holds and is working on,
 * acceptance criteria included (D-157), but not the handoff note, which a checkpoint writes.
 * Once handed in, the body is what the review judges, so it stays as the person reads it.
 */
function agentMayRewrite(tx: Transaction, ticket: Ticket, body: string): void {
  // A ticket nobody holds is the board's to shape; one under way is its holder's.
  if (holderOf(ticket) !== undefined) requireHolder(tx, ticket);
  if (ticket.status === 'in_review') {
    throw fail(
      'PERSON_ONLY',
      `${ticket.id} is in review, so only a person changes its body now.`,
      `Comment on it instead with \`clara comment ${ticket.id}\`. If the work changes, the review sends it back.`,
      { ticket: ticket.id },
    );
  }
  if (getSection(body, HANDOFF_TITLE) !== getSection(ticket.body, HANDOFF_TITLE)) {
    throw fail(
      'INVALID_INPUT',
      `An edit cannot change the handoff note of ${ticket.id}.`,
      `Keep the "${HANDOFF_TITLE}" section as it is, and write it with \`clara checkpoint ${ticket.id}\`.`,
      { ticket: ticket.id },
    );
  }
}

export const ticketUpdate = defineOperation({
  name: 'ticket.update',
  title: 'Edit a ticket',
  description:
    'Changes the fields given and leaves the rest. `null` clears a field. Status, assignee and links have their own operations, so the log says what happened in words. An agent rewrites the body of a ticket nobody holds or one it holds, acceptance criteria included, and keeps the handoff note as it is; it names a branch or pull request only on a ticket it holds and has not handed in, since those say what approving lands. With `base`, the body the edit started from, it refuses when someone has changed the body since, so neither change is lost. With `refine`, or when an agent rewrites the title or description of a raw ticket, the first wording is kept in the ticket\'s "Original" section, which no edit changes. The event records the old and new value of each field that changed, and `why`, the reason given.',
  input: z.strictObject({
    id: idIn,
    title: titleSchema.optional(),
    type: z.enum(TICKET_TYPES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    points: pointsSchema.nullable().optional(),
    estimate_minutes: z.number().int().min(1).max(1000000).nullable().optional(),
    labels: z.array(labelSchema).max(50).optional(),
    add_labels: z.array(labelSchema).max(50).default([]),
    remove_labels: z.array(labelSchema).max(50).default([]),
    epic: idIn.nullable().optional(),
    parent: idIn.nullable().optional(),
    sprint: sprintIn.nullable().optional(),
    release: slugSchema.nullable().optional(),
    due: dateSchema.nullable().optional(),
    branch: branchSchema.nullable().optional(),
    pr: pullRequestSchema.nullable().optional(),
    model: modelSchema.nullable().optional(),
    effort: effortSchema.nullable().optional(),
    repos: z
      .array(repoSchema)
      .max(20)
      .nullable()
      .optional()
      .describe('The repositories its work is in; an empty list or null clears them.'),
    body: descriptionIn.optional(),
    base: descriptionIn
      .optional()
      .describe(
        'The body the edit started from. When the body is no longer this, nothing is saved.',
      ),
    refine: z
      .boolean()
      .default(false)
      .describe(
        'True when this edit refines the ticket: the first time, the title and text as they were are kept in its "Original" section, and it is no longer raw.',
      ),
    why: whySchema.optional(),
  }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: EVERY_DOOR,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    if (input.base !== undefined && input.base !== ticket.body) {
      throw fail(
        'STALE_EDIT',
        `${ticket.id}'s text has changed since you started editing it.`,
        'Copy your text, open the ticket again, and make your change on top of the new version.',
      );
    }
    const next: Ticket = { ...ticket };
    const set = <K extends keyof Ticket>(key: K, value: Ticket[K] | null | undefined) => {
      if (value === undefined) return;
      if (value === null) delete next[key];
      else next[key] = value;
    };
    if (input.title !== undefined) next.title = input.title;
    if (input.priority !== undefined) next.priority = input.priority;
    if (input.type !== undefined && input.type !== ticket.type) {
      if (input.type === 'epic' && ticket.status !== 'todo' && ticket.status !== 'backlog') {
        throw fail(
          'INVALID_INPUT',
          `${ticket.id} is ${ticket.status}; only work that has not started can become an epic.`,
          'Release or finish it first. An epic is never worked on directly.',
        );
      }
      if (ticket.type === 'epic' && epicChildren(ticket.id, tx.liveTickets().values()).length > 0) {
        throw fail(
          'INVALID_INPUT',
          `${ticket.id} is an epic with tickets in it.`,
          'Move those tickets to another epic first.',
        );
      }
      next.type = input.type;
    }
    set('points', input.points);
    set('estimate_minutes', input.estimate_minutes);
    set('due', input.due);
    if (tx.isAgent && (input.branch !== undefined || input.pr !== undefined)) {
      agentMayPoint(tx, ticket, input);
    }
    set('branch', input.branch);
    set('pr', input.pr);
    set('model', input.model);
    set('effort', input.effort);
    if (input.repos !== undefined) {
      const repos = unique(input.repos ?? []);
      if (repos.length === 0) delete next.repos;
      else next.repos = repos;
    }
    if (input.body !== undefined && input.body !== ticket.body) {
      if (getSection(input.body, ORIGINAL_TITLE) !== getSection(ticket.body, ORIGINAL_TITLE)) {
        throw fail(
          'INVALID_INPUT',
          `An edit cannot change what was first written on ${ticket.id}.`,
          `Keep the "${ORIGINAL_TITLE}" section as it is; it holds the ticket as a person wrote it.`,
          { ticket: ticket.id },
        );
      }
      if (tx.isAgent) agentMayRewrite(tx, ticket, input.body);
      next.body = input.body;
    }
    // An agent that rewrites a raw ticket refines it, whether or not it says so, so what a
    // person wrote is never lost (D-160).
    const rewords = next.title !== ticket.title || preamble(next.body) !== preamble(ticket.body);
    const refining = input.refine || (tx.isAgent && rewords && isRaw(ticket));
    let first = false;
    if (refining && getSection(ticket.body, ORIGINAL_TITLE) === undefined && rewords) {
      next.body = setSection(
        next.body,
        ORIGINAL_TITLE,
        originalSection(ticket.title, ticket.body, tx.actor, tx.today),
        { before: HANDOFF_TITLE },
      );
      first = true;
    }
    if (refining) next.refined = tx.ts;
    let labels = input.labels ?? ticket.labels;
    labels = [...labels, ...input.add_labels].filter(
      (label) => !input.remove_labels.includes(label),
    );
    next.labels = unique(labels);
    if (input.epic !== undefined)
      set('epic', input.epic === null ? null : epicFor(tx, next, input.epic));
    if (input.parent !== undefined) {
      set('parent', input.parent === null ? null : parentFor(tx, ticket.id, input.parent));
    }
    if (input.sprint !== undefined)
      set('sprint', input.sprint === null ? null : sprintFor(tx, input.sprint));
    if (input.release !== undefined) {
      set('release', input.release === null ? null : releaseFor(tx, input.release));
    }

    const changed = FIELDS.filter(
      (key) => JSON.stringify(next[key]) !== JSON.stringify(ticket[key]),
    );
    if (changed.length === 0) return { ticket };
    tx.saveTicket(next);
    const data: Record<string, unknown> = { fields: changed };
    if (changed.includes('sprint')) data.sprint = next.sprint ?? null;
    if (changed.includes('points')) data.points = next.points ?? null;
    if (changed.includes('title')) data.title = next.title;
    // What each field was and became, so the history can say what changed (D-161).
    const kept = REMEMBERED.filter((key) => changed.includes(key));
    if (kept.length > 0) {
      data.from = Object.fromEntries(kept.map((key) => [key, ticket[key] ?? null]));
      data.to = Object.fromEntries(kept.map((key) => [key, next[key] ?? null]));
    }
    if (input.why !== undefined) data.why = input.why;
    if (refining) data.first = first;
    tx.emit(refining ? 'refined' : 'updated', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

export const ticketAssign = defineOperation({
  name: 'ticket.assign',
  title: 'Assign a ticket',
  description:
    'Gives a ticket to a person or an agent, or takes it back with `null`. The status does not change.',
  input: z.strictObject({ id: idIn, assignee: assigneeSchema.nullable() }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const assignee = input.assignee ?? undefined;
    if (assignee === ticket.assignee) return { ticket };
    if (assignee !== undefined && ticket.type === 'epic') {
      throw fail(
        'CLAIM_EPIC',
        `${ticket.id} is an epic and cannot be assigned.`,
        'Assign the tickets inside it.',
      );
    }
    const next: Ticket = { ...ticket };
    if (assignee === undefined) delete next.assignee;
    else next.assignee = assignee;
    tx.saveTicket(next);
    const data: Record<string, unknown> = { assignee: assignee ?? null };
    if (ticket.assignee !== undefined) data.was = ticket.assignee;
    tx.emit('assigned', { ticket: ticket.id, data });
    if (assignee !== undefined && isAgentActor(assignee) && !tx.agents().has(assignee.slice(6))) {
      tx.warn(`There is no profile for ${assignee} yet; it will run with its adapter's defaults.`);
    }
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Links
// -----------------------------------------------------------------------------------------

const LINK_KINDS = ['depends_on', 'relates', 'duplicates'] as const;
type LinkKind = (typeof LINK_KINDS)[number];

function linkList(ticket: Ticket, kind: LinkKind): string[] {
  return kind === 'depends_on' ? ticket.depends_on : ticket.links[kind];
}

function withLinks(ticket: Ticket, kind: LinkKind, ids: string[]): Ticket {
  return kind === 'depends_on'
    ? { ...ticket, depends_on: ids }
    : { ...ticket, links: { ...ticket.links, [kind]: ids } };
}

const linkInput = z.strictObject({ id: idIn, kind: z.enum(LINK_KINDS), target: idIn });

export const ticketLink = defineOperation({
  name: 'ticket.link',
  title: 'Link two tickets',
  description:
    '`depends_on` makes a ticket wait for another (loops are refused). `relates` and `duplicates` are notes for people.',
  input: linkInput,
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const target = tx.anyTicket(input.target).id;
    const current = linkList(ticket, input.kind);
    if (current.includes(target)) return { ticket };
    if (target === ticket.id) {
      throw fail(
        'INVALID_INPUT',
        `${ticket.id} cannot be linked to itself.`,
        'Pick another ticket.',
      );
    }
    const ids =
      input.kind === 'depends_on'
        ? dependenciesFor(tx, ticket.id, [...current, target])
        : [...current, target];
    const next = tx.saveTicket(withLinks(ticket, input.kind, ids));
    tx.emit('linked', { ticket: ticket.id, data: { kind: input.kind, target } });
    return { ticket: next };
  },
});

export const ticketUnlink = defineOperation({
  name: 'ticket.unlink',
  title: 'Remove a link between two tickets',
  description:
    'Removes a `depends_on`, `relates` or `duplicates` link. Removing a missing link does nothing.',
  input: linkInput,
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const target = tx.ticketId(input.target);
    const current = linkList(ticket, input.kind);
    if (!current.includes(target)) return { ticket };
    const next = tx.saveTicket(
      withLinks(
        ticket,
        input.kind,
        current.filter((id) => id !== target),
      ),
    );
    tx.emit('unlinked', { ticket: ticket.id, data: { kind: input.kind, target } });
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Order
// -----------------------------------------------------------------------------------------

export const ticketRank = defineOperation({
  name: 'ticket.rank',
  title: 'Reorder a ticket',
  description:
    'Moves a ticket in the one order every list shares: just before or after another ticket of any status, or to the top or bottom of its own column. The board shows each column in this order and the backlog each sprint. Rank decides what is picked first among equal priorities.',
  input: z
    .strictObject({
      id: idIn,
      before: idIn.optional(),
      after: idIn.optional(),
      position: z.enum(['top', 'bottom']).optional(),
    })
    .refine(
      (input) =>
        [input.before, input.after, input.position].filter((value) => value !== undefined)
          .length === 1,
      'give exactly one of before, after or position',
    ),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    const anchor =
      input.before !== undefined
        ? tx.ticket(input.before)
        : input.after !== undefined
          ? tx.ticket(input.after)
          : undefined;
    if (anchor?.id === ticket.id) return { ticket };
    // One order for the whole board: a column, a sprint or a list shows its part of it, so a
    // ticket put next to another stays next to it wherever both are shown.
    const order = [...tx.liveTickets().values()]
      .filter((other) => other.id !== ticket.id)
      .sort(compareRank);
    let index: number;
    if (anchor !== undefined) {
      index = order.findIndex((other) => other.id === anchor.id) + (input.after ? 1 : 0);
    } else {
      const column = order.filter((other) => other.status === ticket.status);
      const edge = input.position === 'top' ? column[0] : column.at(-1);
      // Alone in its column, it is already at both ends.
      if (edge === undefined) return { ticket };
      index = order.indexOf(edge) + (input.position === 'top' ? 0 : 1);
    }

    let rank = rankBetween(order[index - 1]?.rank, order[index]?.rank);
    if (rank === undefined) {
      const spaced = respace(tx, [...order.slice(0, index), ticket, ...order.slice(index)]);
      rank = (spaced[index] as Ticket).rank;
    }
    if (rank === ticket.rank) return { ticket };
    const next = tx.saveTicket({ ...ticket, rank });
    const data: Record<string, unknown> = {};
    if (input.before !== undefined) data.before = anchor?.id;
    if (input.after !== undefined) data.after = anchor?.id;
    if (input.position !== undefined) data.position = input.position;
    tx.emit('ranked', { ticket: ticket.id, data });
    return { ticket: next };
  },
});

// -----------------------------------------------------------------------------------------
// Archive
// -----------------------------------------------------------------------------------------

export const ticketArchive = defineOperation({
  name: 'ticket.archive',
  title: 'Archive a ticket',
  description:
    'Moves a ticket to `archive/`. It leaves the board and lists but keeps its history. A done ticket still counts as a finished dependency; an unfinished one does not, so the tickets that depend on it keep waiting, and the warning names them. `restore` brings it back.',
  input: z.strictObject({ id: idIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.ticket(input.id);
    tx.place(ticket.id, 'archive');
    tx.emit('archived', { ticket: ticket.id, data: { status: ticket.status } });
    if (ticket.status !== 'done') {
      // Archiving does not finish the work, so whatever waits for it waits on, out of sight.
      const waiting = dependents(ticket.id, tx.liveTickets().values())
        .filter((other) => other.status !== 'done')
        .map((other) => other.id)
        .sort((a, b) => ticketNumber(a) - ticketNumber(b));
      const names =
        waiting.length === 1
          ? waiting[0]
          : `${waiting.slice(0, -1).join(', ')} and ${waiting.at(-1)}`;
      tx.warn(
        waiting.length === 0
          ? `${ticket.id} was ${ticket.status}, not done.`
          : `${ticket.id} was ${ticket.status}, not done, so ${names} still ${
              waiting.length === 1 ? 'waits' : 'wait'
            } for it. To go on without it, run \`clara unlink ${
              waiting.length === 1 ? waiting[0] : '<id>'
            } depends_on ${ticket.id}\`.`,
      );
    }
    return { ticket };
  },
});

export const ticketRestore = defineOperation({
  name: 'ticket.restore',
  title: 'Restore an archived ticket',
  description: 'Brings an archived ticket back to the board, as it was when it was archived.',
  input: z.strictObject({ id: idIn }),
  output: ticketResult,
  callers: PEOPLE_AND_AGENTS,
  doors: NO_MCP,
  readOnly: false,
  run(tx, input) {
    const ticket = tx.anyTicket(input.id);
    if (!tx.isArchived(ticket.id)) {
      throw fail('INVALID_INPUT', `${ticket.id} is not archived.`, 'It is on the board already.');
    }
    tx.place(ticket.id, 'live');
    tx.emit('restored', { ticket: ticket.id });
    return { ticket };
  },
});

/** Every status, for help text and the board's columns. */
export const TICKET_STATUSES = STATUSES;
