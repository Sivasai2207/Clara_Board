/**
 * The tools an agent sees over MCP (D5, D-073). Each runs operations from the registry
 * through the same engine as the command line, so a rule of the board holds in every door by
 * construction. Each answers in compact text, because an agent pays for every token it
 * reads: one line per ticket in a list, Markdown for one ticket. Whatever came from the board
 * is kept to one line with nothing hidden in it, or fenced as information.
 *
 * No tool deletes a ticket, a comment or a line of the log; the two that write over text, an
 * edit and a checkpoint's handoff note, say so. Archiving, rejecting and assigning work to
 * others are left to people, in the command line and the web board.
 */
import { fence } from '../library/context/fence.js';
import {
  contextMarkdown,
  oneLine,
  ticketLine,
  ticketLines,
  ticketMarkdown,
} from '../library/context/render.js';
import { fail } from '../library/errors.js';
import { parseCriteria } from '../library/format/body.js';
import { STATUSES, type Ticket } from '../library/model/types.js';
import { runAsk } from '../library/ops/asks.js';
import {
  brainCapture,
  brainDelete,
  brainIndex,
  brainInit,
  brainLint,
  brainMap,
  brainRead,
  brainRename,
  brainSearch,
  brainWrite,
} from '../library/ops/brain.js';
import { cutText, ideaGet, ideaOpening, ticketContext } from '../library/ops/context.js';
import type { Operation } from '../library/ops/define.js';
import { knowledgePropose } from '../library/ops/knowledge.js';
import { planApply, planPropose } from '../library/ops/plan.js';
import { projectShow, projectStandup } from '../library/ops/project.js';
import type { AnyOperation } from '../library/ops/registry.js';
import { inputJsonSchema, type JsonSchemaObject } from '../library/ops/schema.js';
import { sprintClose, sprintCreate, sprintShow, sprintStart } from '../library/ops/sprints.js';
import {
  ticketCreate,
  ticketGet,
  ticketList,
  ticketNext,
  ticketUpdate,
} from '../library/ops/tickets.js';
import { timeReport } from '../library/ops/time.js';
import {
  ticketApprove,
  ticketBlock,
  ticketCheckpoint,
  ticketClaim,
  ticketComment,
  ticketComplete,
  ticketMove,
  ticketRelease,
  ticketRequestChanges,
} from '../library/ops/workflow.js';

/** What an operation gives back. */
export type OutputOf<T> = T extends Operation<unknown, infer O> ? O : never;

/** Runs one operation as the caller and gives back its value. */
export type Call = <I, O>(operation: Operation<I, O>, input: Record<string, unknown>) => Promise<O>;

export interface ToolSpec {
  /** `clara_claim`. */
  name: string;
  title: string;
  description: string;
  /** The operations it runs. The tool only reads when every one of them only reads. */
  operations: readonly AnyOperation[];
  /** What it takes. Default: the input of its one operation. */
  input?: JsonSchemaObject;
  /** Fields of `input` the tool reads itself and passes to no operation: a verdict picks one. */
  own?: readonly string[];
  /**
   * What it writes over, when it does: then it is annotated `destructiveHint`. No tool deletes
   * a ticket, a comment or a line of the log, but an edit replaces the text it is given.
   */
  replaces?: string;
  /**
   * Offered only by a server a dispatched run started (`CLARA_RUN`). The server fills in
   * `run` from there before the tool sees the arguments, so a call cannot name another run.
   */
  inRun?: true;
  run(call: Call, args: Record<string, unknown>): Promise<string>;
}

/** The most ticket lines a list shows before it asks for a narrower query. */
export const LIST_LIMIT = 100;

const IDEA_LIMIT = 1500;

/**
 * Tickets one to a line, fenced: their titles were written by whoever made them. At most
 * LIST_LIMIT of them, then how many more there are and the query that shows them all.
 */
function listed(
  label: string,
  tickets: readonly Ticket[],
  waiting: Readonly<Record<string, readonly string[]>> = {},
  query = '',
): string {
  const shown = tickets.slice(0, LIST_LIMIT);
  const text = fence(label, ticketLines(shown, waiting));
  if (shown.length === tickets.length) return text;
  return `${text}
${more(tickets.length - shown.length, query)}`;
}

/** What a list cut at LIST_LIMIT says after it. */
function more(left: number, query: string): string {
  const narrow = query === '' ? 'a query' : `\`${query}\``;
  return `${count(left, 'more ticket')} ${left === 1 ? 'is' : 'are'} not shown: \`clara_list\` with ${narrow} lists them all.`;
}

/** "1 ticket", "3 tickets". */
function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The one tool of one operation, which takes that operation's input as it is. */
function plain<I, O>(
  name: string,
  op: Operation<I, O>,
  render: (value: O) => string,
  more: { title?: string; description?: string; replaces?: string } = {},
): ToolSpec {
  return {
    name,
    title: more.title ?? op.title,
    description: more.description ?? op.description,
    operations: [op],
    ...(more.replaces === undefined ? {} : { replaces: more.replaces }),
    async run(call, args) {
      return render(await call(op, args));
    },
  };
}

const project: ToolSpec = {
  name: 'clara_project',
  title: 'Start here',
  description:
    'Start here. The project in short: what it is for, how much work is in each status, the active sprint, the work you hold, and how many tickets are ready for you.',
  operations: [projectShow, ideaGet, ticketList, ticketNext, timeReport],
  input: {
    type: 'object',
    properties: {
      time: {
        type: 'boolean',
        description: 'Read human-confirmed study-time records instead of the project summary.',
      },
    },
    additionalProperties: false,
  },
  own: ['time'],
  async run(call, args) {
    if (args.time === true) return fence('json', JSON.stringify(await call(timeReport, {})));
    const board = await call(projectShow, {});
    const idea = await call(ideaGet, {});
    const mine = await call(ticketList, {
      query: 'is:mine status:in_progress,blocked,in_review sort:-updated',
    });
    const next = await call(ticketNext, { limit: 1 });

    const lines = [`# ${oneLine(board.name)} (${board.key})`, ''];
    const opening = ideaOpening(idea.text);
    lines.push(
      opening === ''
        ? 'Nobody has written down the idea yet (`.clara/idea.md`). Ask a person what the project is for before planning work.'
        : fence('the idea', cutText(opening, IDEA_LIMIT)),
      '',
    );
    const statuses = STATUSES.filter((status) => (board.counts[status] ?? 0) > 0).map(
      (status) => `${board.counts[status]} ${status}`,
    );
    lines.push(
      `Tickets: ${statuses.length === 0 ? 'none yet' : statuses.join(' · ')}`,
      board.active_sprint === undefined
        ? 'Sprint: none running'
        : `Sprint: ${board.active_sprint.id} ${oneLine(board.active_sprint.name)}${board.active_sprint.end === undefined ? '' : `, ends ${board.active_sprint.end}`}${board.active_sprint.goal === undefined ? '' : `. Goal: ${oneLine(board.active_sprint.goal)}`}`,
      `Review: ${board.review.mode}${board.review.reviewer === null ? '' : `, by ${oneLine(board.review.reviewer)}`}`,
      `Checks before review: ${board.checks.length === 0 ? 'none' : board.checks.map(oneLine).join(', ')}`,
      '',
    );
    if (mine.tickets.length === 0) {
      lines.push('You hold no work in progress.');
    } else {
      lines.push('Your work:', listed('your tickets', mine.tickets, mine.waiting));
      if (mine.tickets.some((ticket) => ticket.status === 'in_progress')) {
        lines.push('Carry on with it: `clara_context` shows where it stands.');
      }
    }
    lines.push(
      next.ready === 0
        ? 'Nothing else is ready for you.'
        : `${count(next.ready, 'ticket')} ${next.ready === 1 ? 'is' : 'are'} ready for you: \`clara_next\` suggests the best.`,
    );
    if (next.raw > 0) lines.push(rawLine(next.raw));
    if (board.problems.length > 0) {
      lines.push(
        '',
        `${count(board.problems.length, 'file')} in .clara could not be read. Tell a person; \`clara doctor\` explains.`,
      );
    }
    return lines.join('\n');
  },
};

/** How many tickets a person wrote that nobody has refined, and what to do about them (D-160). */
function rawLine(raw: number): string {
  return `${count(raw, 'ticket')} ${raw === 1 ? 'was' : 'were'} written by hand and ${raw === 1 ? 'is' : 'are'} not refined yet (\`is:raw\`). When you plan or before you start one, refine it with \`clara_update\` and \`refine: true\`: a clear title, a description and acceptance criteria. What the person wrote is kept.`;
}

const next = plain(
  'clara_next',
  ticketNext,
  (value) => {
    const lines: string[] = [];
    if (value.tickets.length === 0) {
      lines.push(
        'Nothing is ready for you. See what is in progress or blocked with `clara_list`, or ask a person.',
      );
    } else {
      const shown =
        value.tickets.length === 1 ? 'The best:' : `The best ${value.tickets.length}, best first:`;
      lines.push(
        `${count(value.ready, 'ticket')} ${value.ready === 1 ? 'is' : 'are'} ready for you. ${value.ready === 1 ? 'It is:' : shown}`,
        listed('ready tickets', value.tickets),
        'Claim one with `clara_claim`, then read it with `clara_context`.',
      );
    }
    if (value.raw > 0) lines.push(rawLine(value.raw));
    return lines.join('\n');
  },
  {
    description:
      'The best ready ticket for you: in todo, every dependency done, free or already yours; the active sprint first, then priority, then rank. It does not claim it. It also says how many tickets a person wrote are not refined yet.',
  },
);

const list = plain(
  'clara_list',
  ticketList,
  (value) => {
    if (value.count === 0) return 'No tickets match.';
    const shown = value.tickets.slice(0, LIST_LIMIT);
    const lines = [
      `${count(value.count, 'ticket')} ${value.count === 1 ? 'matches' : 'match'}.`,
      listed('tickets', shown, value.waiting),
    ];
    if (value.count > shown.length) {
      lines.push(
        `The first ${shown.length} are shown. Narrow the query, or add limit:N or sort: to it.`,
      );
    }
    return lines.join('\n');
  },
  {
    description:
      'Tickets that match a query, one line each: `status:todo label:auth`, `is:ready`, `is:mine`, `epic:GEN-4 sort:-priority`. Without a query, every live ticket by priority and rank. The query language is in docs/QUERY.md.',
  },
);

/** One ticket as `clara_get` and the `clara://ticket/{id}` resource give it. */
export function ticketView(value: OutputOf<typeof ticketGet>): string {
  return ticketMarkdown(value.ticket, {
    waiting: value.waiting_for,
    blocks: value.blocks,
    archived: value.archived,
    ...('progress' in value ? { progress: value.progress } : {}),
  });
}

const get = plain('clara_get', ticketGet, ticketView);

const context = plain('clara_context', ticketContext, (value) => contextMarkdown(value), {
  description:
    'Everything worth reading before starting a ticket, within a size budget: its acceptance criteria, the handoff note, open review notes, answered questions, what each dependency delivered and which files it changed, the epic, the playbooks and decisions people accepted that bear on it, the conventions, the opening of the idea, recent comments and the checks. Read it before you write code.',
});

const create = plain(
  'clara_create',
  ticketCreate,
  (value) =>
    `Created ${ticketLine(value.ticket)}\n${
      value.ticket.status === 'backlog'
        ? 'It waits in the backlog until a person decides it is ready.'
        : 'It is ready to be claimed.'
    }`,
  {
    description:
      'Adds a ticket with the next free id. Use it for extra work you find, instead of quietly doing it. Agents create in the backlog, where a person decides when it is ready. Write acceptance criteria that can be checked.',
  },
);

const update = plain(
  'clara_update',
  ticketUpdate,
  (value) => `Updated ${ticketLine(value.ticket)}`,
  {
    description:
      'Changes the fields given and leaves the rest. `null` clears a field. Claiming, blocking and completing have their own tools, so the log says what happened in words; a person in a planning chat moves tickets with clara_schedule. You rewrite the body of a ticket nobody holds or one you hold, and keep its handoff note and its "Original" section as they are; you name a branch or pull request only on a ticket you hold and have not handed in. Set `refine: true` when you improve a ticket a person wrote: a clear title, a description, acceptance criteria that can be checked, and the model and effort it needs; what they wrote is kept. Put the reason the person gave in `why`, and ask for one before moving a ticket to another sprint or changing its points or priority when none was given.',
    replaces: 'the value of each field it is given',
  },
);

const claim = plain('clara_claim', ticketClaim, (value) =>
  [
    `You hold ${value.ticket.id} now. It is in progress.`,
    ticketLine(value.ticket),
    'Read it with `clara_context`, work in small steps, and save where you are with `clara_checkpoint`.',
  ].join('\n'),
);

const release = plain(
  'clara_release',
  ticketRelease,
  (value) => `Released ${value.ticket.id}. It is in ${value.ticket.status} and nobody holds it.`,
  {
    description:
      'Gives a ticket back so someone else can claim it: clears the assignee and, if it was started, returns it to todo. Say why in the note, and checkpoint first so the next holder can carry on.',
  },
);

const checkpoint = plain(
  'clara_checkpoint',
  ticketCheckpoint,
  (value) => {
    const criteria = parseCriteria(value.ticket.body);
    const met = criteria.filter((criterion) => criterion.done).length;
    return `Saved the handoff on ${value.ticket.id}.${criteria.length === 0 ? '' : ` Criteria met: ${met} of ${criteria.length}.`}`;
  },
  { replaces: 'the handoff note, with the one it is given' },
);

const block = plain(
  'clara_block',
  ticketBlock,
  (value) =>
    [
      `${value.ticket.id} is blocked until a person answers.`,
      'Stop work on it. Pick other work with `clara_next`; when the answer comes, the ticket is in progress again and still yours.',
    ].join('\n'),
  {
    description:
      'Stops work on a ticket you hold until a person answers one question. Use it whenever you are stuck or a decision is needed: never guess. Ask one clear question that can be answered in a sentence.',
  },
);

const comment = plain(
  'clara_comment',
  ticketComment,
  (value) =>
    `Commented on ${value.ticket.id}.${
      value.mentions.length === 0
        ? ''
        : ` It is now in the "needs you" list of ${value.mentions.map((name) => `@${oneLine(name)}`).join(', ')}.`
    }`,
);

const complete = plain(
  'clara_complete',
  ticketComplete,
  (value) =>
    value.ticket.status === 'done'
      ? `${value.ticket.id} is done.`
      : [
          `${value.ticket.id} is in review. A reviewer approves it or sends it back with notes.`,
          'Pick the next ticket with `clara_next`.',
        ].join('\n'),
  {
    description:
      'Hands in a ticket you hold: a summary of what changed and how it was tested, and the commit, branch or pull request. It moves to review; never mark your own work done. When the board has checks, run `clara verify <id>` in the repository on the commit you hand in, and pass that commit: completing is refused until every check has passed on it.',
  },
);

const approveFields = inputJsonSchema(ticketApprove).properties ?? {};

/**
 * Both verdicts take an id and a note, so the tool offers each as the operations check it. The
 * note keeps the shorter limit of the two, so a note the tool accepts is one both accept.
 */
const reviewInput: JsonSchemaObject = {
  type: 'object',
  properties: {
    id: { ...approveFields.id },
    verdict: {
      type: 'string',
      enum: ['approve', 'request_changes'],
      description: 'approve moves the work to done; request_changes sends it back to its holder.',
    },
    note: {
      ...approveFields.note,
      description:
        'For request_changes, what must change, so the next attempt gets it right. For approve, a note for the log.',
    },
  },
  required: ['id', 'verdict'],
  additionalProperties: false,
};

const review: ToolSpec = {
  name: 'clara_review',
  title: 'Review work',
  description:
    'Approves a ticket in review, or sends it back with notes on what to change. Whether an agent may review depends on the board: only in `agent` review mode, only as the named reviewer, and never its own work.',
  operations: [ticketApprove, ticketRequestChanges],
  input: reviewInput,
  own: ['verdict'],
  async run(call, args) {
    const { verdict, ...rest } = args;
    if (verdict === 'approve') {
      const value = await call(ticketApprove, rest);
      return `Approved ${value.ticket.id}. It is done.`;
    }
    if (verdict === 'request_changes') {
      const value = await call(ticketRequestChanges, rest);
      return `Sent ${value.ticket.id} back to ${value.ticket.assignee === undefined ? 'its holder' : oneLine(value.ticket.assignee)} with your note.`;
    }
    throw fail(
      'INVALID_INPUT',
      verdict === undefined
        ? 'verdict is required.'
        : 'verdict must be approve or request_changes.',
      'Pass verdict: "approve" to accept the work, or "request_changes" with a note to send it back.',
    );
  },
};

const plan = plain(
  'clara_plan_propose',
  planPropose,
  (value) => {
    const { plan: p } = value;
    const parts = [
      count(p.epics.length, 'epic'),
      count(p.stories.length, 'story', 'stories'),
      ...(p.changes.length > 0 ? [count(p.changes.length, 'change')] : []),
      ...(p.obsolete.length > 0 ? [`${count(p.obsolete.length, 'ticket')} marked obsolete`] : []),
    ];
    return [
      `Proposed plan ${p.id}: ${parts.join(', ')}.`,
      'Nothing is on the board yet. A person reviews it, edits it and applies it, with `clara plan apply` or beside the idea in the web app; do not create its tickets yourself.',
      ...(p.questions.length > 0
        ? [`They will see your ${count(p.questions.length, 'open question')} with it.`]
        : []),
    ].join('\n');
  },
  {
    description:
      'Proposes a plan for this project, for a person to review, edit and apply: epics, and stories with acceptance criteria, sizes, labels and dependencies, a suggested sprint split, risks and open questions. Nothing reaches the board until a person applies it, in one commit. Read the idea (`clara://idea`) and the tickets already there first, and plan only what is not on the board; with the idea partly built, also give changes to tickets there and the tickets it no longer needs. Give each new epic and story a short ref of your own (E1, S1) so stories can name their epic and what they wait for. Keep stories to one working session, 1 to 5 points. A plan with a problem is refused with every problem listed: fix them all and propose it again.',
  },
);

/**
 * What a planning chat does to the schedule once the person has said so (D-173): apply a plan
 * they agreed to, make a sprint, start one, close one. Each field is the tool's own, because
 * each action builds its operation's input itself.
 */
const scheduleInput: JsonSchemaObject = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['move', 'apply_plan', 'create_sprint', 'start_sprint', 'close_sprint'],
      description:
        'move puts a ticket in another status, as the person asked; apply_plan puts the plan in review on the board, with the person’s words in said; create_sprint makes a sprint in planning; start_sprint makes one active; close_sprint closes it and moves what is unfinished into another sprint, or out of any.',
    },
    ticket: {
      type: 'string',
      maxLength: 40,
      description: 'For move: the ticket, such as GEN-12.',
    },
    to: {
      type: 'string',
      enum: [...STATUSES],
      description:
        'For move: backlog, todo, in_progress (which claims it), blocked, in_review or done. An agent never moves a ticket into review or to done; complete and review do that.',
    },
    why: {
      type: 'string',
      minLength: 1,
      maxLength: 500,
      description: 'For move: the reason the person gave, for the log.',
    },
    said: {
      type: 'string',
      minLength: 1,
      maxLength: 1000,
      description:
        'For apply_plan: the words in which the person said to apply it, as they wrote them. Never apply a plan nobody agreed to.',
    },
    plan: {
      type: 'string',
      maxLength: 40,
      description: 'For apply_plan: the plan’s id. Left out, the one plan in review.',
    },
    backlog: {
      type: 'boolean',
      description: 'For apply_plan: true puts the new tickets in the backlog instead of todo.',
    },
    sprint: {
      type: 'string',
      maxLength: 40,
      description:
        'For start_sprint and close_sprint: the sprint, such as S3. close_sprint left without it closes the active one.',
    },
    into: {
      type: 'string',
      maxLength: 40,
      description: 'For close_sprint: the sprint that takes the unfinished tickets.',
    },
    name: { type: 'string', minLength: 1, maxLength: 200, description: 'For create_sprint.' },
    goal: {
      type: 'string',
      maxLength: 2000,
      description: 'For create_sprint: what the sprint is for, in a sentence.',
    },
    start: { type: 'string', maxLength: 10, description: 'For create_sprint: YYYY-MM-DD.' },
    end: { type: 'string', maxLength: 10, description: 'For create_sprint: YYYY-MM-DD.' },
  },
  required: ['action'],
  additionalProperties: false,
};

const schedule: ToolSpec = {
  name: 'clara_schedule',
  title: 'Move the work, apply a plan, run sprints',
  description:
    'Changes the schedule when the person says to, in the chat: moves a ticket to another status, applies the plan they agreed to, makes, starts or closes a sprint. Show them what will change and ask first; pass their words in `said` when you apply a plan, and their reason in `why` when you move a ticket. Put a ticket in a sprint with clara_update.',
  operations: [ticketMove, planApply, sprintCreate, sprintStart, sprintClose],
  input: scheduleInput,
  own: Object.keys(scheduleInput.properties ?? {}),
  async run(call, args) {
    const { action, ...rest } = args;
    const given = (keys: string[]) =>
      Object.fromEntries(
        keys.filter((key) => rest[key] !== undefined).map((key) => [key, rest[key]]),
      );
    if (action === 'move') {
      const value = await call(ticketMove, {
        id: rest.ticket,
        to: rest.to,
        ...(rest.why === undefined ? {} : { why: rest.why }),
      });
      return `Moved ${ticketLine(value.ticket)}`;
    }
    if (action === 'apply_plan') {
      const value = await call(planApply, {
        ...(rest.plan === undefined ? {} : { id: rest.plan }),
        ...(rest.backlog === true ? { status: 'backlog' } : {}),
        ...(rest.said === undefined ? {} : { said: rest.said }),
      });
      const parts = [
        `${count(value.created.length, 'ticket')} made`,
        `${count(value.changed.length, 'ticket')} changed`,
        `${count(value.archived.length, 'ticket')} archived`,
        `${count(value.sprints.length, 'sprint')} made`,
      ];
      return [
        `Applied plan ${value.plan.id}: ${parts.join(', ')}.`,
        value.created.length === 0 ? '' : `New: ${value.created.join(', ')}.`,
        'People see it on the board now.',
      ]
        .filter((line) => line !== '')
        .join('\n');
    }
    if (action === 'create_sprint') {
      const value = await call(sprintCreate, given(['name', 'goal', 'start', 'end']));
      return `Made ${value.sprint.id}: ${oneLine(value.sprint.name)}, in planning. Put tickets in it with clara_update and sprint: "${value.sprint.id}".`;
    }
    if (action === 'start_sprint') {
      const value = await call(sprintStart, { id: rest.sprint });
      return `${value.sprint.id} is active. When the person tells you what was said in planning, capture it with clara_brain.`;
    }
    if (action === 'close_sprint') {
      const value = await call(sprintClose, {
        ...(rest.sprint === undefined ? {} : { id: rest.sprint }),
        ...(rest.into === undefined ? {} : { into: rest.into }),
      });
      return `Closed ${value.sprint.id}. Ask the team what went well and what to change, and capture it with clara_brain.`;
    }
    throw fail(
      'INVALID_INPUT',
      action === undefined
        ? 'action is required.'
        : 'action must be move, apply_plan, create_sprint, start_sprint or close_sprint.',
      'Pass action: "move" with a ticket and to, "apply_plan" with said, "create_sprint" with a name, "start_sprint" or "close_sprint" with a sprint.',
    );
  },
};

const sprint = plain('clara_sprint', sprintShow, (value) => {
  const { sprint: s } = value;
  const window = [s.start, s.end].filter((day) => day !== undefined).join(' to ');
  const lines = [`${s.id}: ${oneLine(s.name)} (${s.status}${window === '' ? '' : `, ${window}`})`];
  if (s.goal !== undefined) lines.push(`Goal: ${oneLine(s.goal)}`);
  lines.push(
    `Done: ${value.done} of ${count(value.tickets.length, 'ticket')}, ${value.points_done} of ${count(value.points, 'point')}.`,
  );
  if (value.tickets.length > 0) {
    lines.push(listed(`tickets in ${s.id}`, value.tickets, {}, `sprint:${s.id}`));
  }
  return lines.join('\n');
});

const standup = plain('clara_standup', projectStandup, (value) => {
  const report: string[] = [];
  const cut: string[] = [];
  const section = (title: string, tickets: Ticket[], query: string) => {
    if (report.length > 0) report.push('');
    report.push(`${title} (${tickets.length}):`);
    report.push(tickets.length === 0 ? 'Nothing.' : ticketLines(tickets.slice(0, LIST_LIMIT)));
    if (tickets.length > LIST_LIMIT) cut.push(more(tickets.length - LIST_LIMIT, query));
  };
  section(
    `Done in the last ${value.since}`,
    value.done,
    `status:done completed<=${value.since} sort:-completed`,
  );
  section('Waiting for review', value.in_review, 'status:in_review');
  section('In progress', value.in_progress, 'status:in_progress');
  section('Blocked', value.blocked, 'status:blocked');
  const lines = [`Standup for the last ${value.since}.`, fence('standup', report.join('\n'))];
  if (cut.length > 0) {
    lines.push(`Each list stops at ${LIST_LIMIT} tickets. ${cut.join(' ')}`);
  }
  if (value.stale.length > 0) {
    lines.push(`No news for a while: ${value.stale.join(', ')}.`);
  }
  return lines.join('\n');
});

/** Every tool, in the order an agent meets them. */
/** How many notes the map lists before it says how many more there are. */
const MAP_LIMIT = 200;

const brainInput: JsonSchemaObject = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'search',
        'read',
        'write',
        'rename',
        'delete',
        'capture',
        'propose',
        'map',
        'lint',
        'index',
        'init',
      ],
      description:
        'search finds notes by words; read gives one note whole, with its links and backlinks; write saves a note whole; rename moves a note to another name or folder and points every link at it; delete removes a note, listing what linked to it; capture files a meeting, a chat or the day as a new note with links; propose drafts a playbook or decision a person accepts before it reaches any context pack; map lists every note by folder; lint finds what the brain has lost track of; index writes index.md again from the pages there are; init lays down the first notes where there are none.',
    },
    kind: {
      type: 'string',
      enum: ['meeting', 'conversation', 'daily', 'playbook', 'decision'],
      description:
        'For capture: a meeting goes to meetings/, a chat to conversations/, the day to daily/<date>.md. For propose: a playbook, how to do something here that you had to work out, or a decision, a choice made and why.',
    },
    title: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description:
        'For capture: such as "Sprint 2 planning"; a daily note needs none. For propose: what the note is about, which it needs.',
    },
    type: {
      type: 'string',
      enum: ['planning', 'standup', 'review', 'retro', 'demo', 'one-on-one', 'other'],
      description: 'For capture of a meeting: what kind of meeting it was.',
    },
    people: {
      type: 'array',
      maxItems: 50,
      items: { type: 'string', maxLength: 46 },
      description: 'For capture: who was there, people by name, agents as agent:<name>.',
    },
    tickets: {
      type: 'array',
      maxItems: 100,
      items: { type: 'string', maxLength: 40 },
      description: 'For capture and propose: the tickets it was about, by id.',
    },
    labels: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string', maxLength: 40 },
      description: 'For propose: the labels of the work it bears on, so it reaches those agents.',
    },
    files: {
      type: 'array',
      maxItems: 50,
      items: { type: 'string', maxLength: 512 },
      description: 'For propose: the paths or globs it is about, such as src/auth/**.',
    },
    query: {
      type: 'string',
      maxLength: 500,
      description:
        'For search: the words to find. `in:people` keeps to a folder, `kind:decision` to a kind of note, `tag:auth` to a tag.',
    },
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description:
        'For read, write, rename and delete: the note’s path in .clara, such as docs/status.md, people/ada.md or phases/Phase 1.md.',
    },
    to: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'For rename: where the note goes, such as people/ada-lovelace.md.',
    },
    text: {
      type: 'string',
      maxLength: 200_000,
      description:
        'For write: the whole new text, in Markdown. For capture: what was said and decided. For propose: the playbook or decision, short and specific. Link notes with [[their name]] and name tickets by id.',
    },
    version: {
      type: 'string',
      maxLength: 200,
      description:
        'For write, rename and delete: the version read gave. Leave it out only to write a new note.',
    },
  },
  required: ['action'],
  additionalProperties: false,
};

const brain: ToolSpec = {
  name: 'clara_brain',
  title: 'The project’s second brain',
  description:
    'The project’s wiki: the notes in .clara (the brief, status, phases, people, decisions, conversations, every ticket) and the repository’s own documents under @repo/, read only, linked to each other. Read index.md first, then the pages you need; search before you decide something the team may have decided. When a ticket lands or a chat settles something, write it down: update the page it changes or write a new one, link it with [[its name]], then run index. When the person tells you about a meeting (planning, standup, retro) or pastes its notes, capture it. Handing a ticket in writes its conversation note by itself. Worked out something the next agent would have to work out again, or made a choice others should keep to? Propose it as a playbook or decision; a person accepts it before it reaches anyone. Run lint at the end of a sprint and fix what it finds. Read a note before you change it and pass back its version.',
  operations: [
    brainSearch,
    brainRead,
    brainWrite,
    brainRename,
    brainDelete,
    brainCapture,
    knowledgePropose,
    brainMap,
    brainLint,
    brainIndex,
    brainInit,
  ],
  input: brainInput,
  // Each action builds its operation's input itself, so every field is the tool's own.
  own: [
    'action',
    'query',
    'path',
    'to',
    'text',
    'version',
    'kind',
    'title',
    'type',
    'people',
    'tickets',
    'labels',
    'files',
  ],
  replaces: 'the note at path, whole',
  async run(call, args) {
    const { action, ...rest } = args;
    if (action === 'search') {
      const value = await call(brainSearch, { query: rest.query ?? '', limit: 20 });
      if (value.hits.length === 0) return 'No note matches. `map` lists them all.';
      const lines = value.hits.map(
        (hit) => `${hit.path} (${hit.kind}): ${oneLine(hit.title)}\n  ${oneLine(hit.snippet)}`,
      );
      const more =
        value.total > value.hits.length
          ? `\n${value.total - value.hits.length} more match; add words to narrow it.`
          : '';
      return `${count(value.total, 'note')} found.\n${fence('notes', lines.join('\n'))}${more}`;
    }
    if (action === 'read') {
      const value = await call(brainRead, { path: rest.path });
      const named = (links: { path: string }[]) =>
        links.length === 0 ? 'none' : links.map((link) => link.path).join(', ');
      const version =
        value.version !== undefined
          ? `version ${value.version}`
          : value.note.path.startsWith('@')
            ? 'read only'
            : 'no page yet: write one without a version';
      return [
        `${value.note.path} (${value.note.kind}), ${version}.`,
        `Links to: ${named(value.links)}.`,
        `Linked from: ${named(value.backlinks)}.`,
        fence('note', value.text),
      ].join('\n');
    }
    if (action === 'write') {
      const value = await call(brainWrite, {
        path: rest.path,
        text: rest.text,
        ...(rest.version === undefined ? {} : { version: rest.version }),
      });
      if (!value.changed) return `${value.path} already says exactly that. Nothing changed.`;
      return `${value.created ? 'Wrote' : 'Saved'} .clara/${value.path}. People see it in the brain on the board.`;
    }
    if (action === 'rename') {
      const value = await call(brainRename, {
        path: rest.path,
        to: rest.to,
        ...(rest.version === undefined ? {} : { version: rest.version }),
      });
      if (value.path === value.to) return `${value.path} is already there. Nothing changed.`;
      const links =
        value.relinked.length === 0
          ? 'No other note linked to it.'
          : `Pointed the links in ${value.relinked.join(', ')} at it.`;
      const left =
        value.left.length === 0
          ? ''
          : ` Links in ${value.left.join(', ')} still name the old place; they change through their own commands.`;
      return `Moved .clara/${value.path} to .clara/${value.to}. ${links}${left}`;
    }
    if (action === 'delete') {
      const value = await call(brainDelete, {
        path: rest.path,
        ...(rest.version === undefined ? {} : { version: rest.version }),
      });
      return value.linked_from.length === 0
        ? `Deleted .clara/${value.path}. No note linked to it.`
        : `Deleted .clara/${value.path}. These notes still link to it, and the links lead nowhere now: ${value.linked_from.join(', ')}.`;
    }
    if (action === 'capture') {
      const value = await call(brainCapture, {
        kind: rest.kind,
        text: rest.text,
        ...(rest.title === undefined ? {} : { title: rest.title }),
        ...(rest.type === undefined ? {} : { type: rest.type }),
        ...(rest.people === undefined ? {} : { people: rest.people }),
        ...(rest.tickets === undefined ? {} : { tickets: rest.tickets }),
      });
      return `${value.created ? 'Wrote' : 'Added to'} .clara/${value.path}, and a line in log.md. Every chat and person can read it now.`;
    }
    if (action === 'propose') {
      const value = await call(knowledgePropose, {
        kind: rest.kind,
        title: rest.title,
        body: rest.text,
        ...(rest.tickets === undefined ? {} : { tickets: rest.tickets }),
        ...(rest.labels === undefined ? {} : { labels: rest.labels }),
        ...(rest.files === undefined ? {} : { files: rest.files }),
      });
      return [
        `Proposed the ${value.note.kind} "${oneLine(value.note.title)}" as a draft, in .clara/${value.note.path}.`,
        'A person accepts it before it reaches any context pack; until then nothing changes for other agents.',
      ].join('\n');
    }
    if (action === 'init') {
      const value = await call(brainInit, {});
      return value.written.length === 0
        ? 'The brain has its first notes already. Nothing changed.'
        : `Wrote ${value.written.map((path) => `.clara/${path}`).join(', ')}.`;
    }
    if (action === 'map') {
      const value = await call(brainMap, {});
      // The board's own records are listed elsewhere, and the files notes name are code. People,
      // agents and labels with no page yet are listed so a chat can write one.
      const notes = value.notes.filter((note) => note.kind !== 'ticket' && note.kind !== 'code');
      const tickets = value.notes.filter((note) => note.kind === 'ticket').length;
      const lines = notes
        .slice(0, MAP_LIMIT)
        .map(
          (note) =>
            `${note.path}: ${oneLine(note.title)}${note.virtual === true ? ' (no page yet)' : ''}`,
        );
      const cut =
        notes.length > MAP_LIMIT ? `\n${notes.length - MAP_LIMIT} more; search to find them.` : '';
      return (
        [
          `${oneLine(value.project.name)}: ${count(notes.length, 'note')} and ${count(tickets, 'ticket')}. Tickets are listed with clara_list.`,
          fence(
            'notes',
            lines.length === 0
              ? 'No notes yet. Run `npx clara brain init` to start.'
              : lines.join('\n'),
          ),
        ].join('\n') + cut
      );
    }
    if (action === 'lint') {
      const value = await call(brainLint, { limit: 50 });
      if (value.total === 0) return 'The brain is in order: nothing to fix.';
      const lines = value.findings.map(
        (finding) => `${finding.kind} ${finding.path}: ${oneLine(finding.note)}`,
      );
      const more =
        value.total > value.findings.length
          ? `\n${value.total - value.findings.length} more; fix these and run lint again.`
          : '';
      return `${count(value.total, 'thing')} to fix.\n${fence('findings', lines.join('\n'))}${more}`;
    }
    if (action === 'index') {
      const value = await call(brainIndex, {});
      return value.changed
        ? `Wrote .clara/${value.path}: ${count(value.pages, 'page')}, and an entry in log.md.`
        : `${value.path} already lists all ${count(value.pages, 'page')}. Nothing changed.`;
    }
    throw fail(
      'INVALID_INPUT',
      action === undefined
        ? 'action is required.'
        : 'action must be search, read, write, rename, delete, capture, propose, map, lint, index or init.',
      'Pass action: "search" with a query, "read", "write" or "delete" with a path, "rename" with a path and to, "capture" or "propose" with a kind and text, "map", "lint", "index" or "init".',
    );
  },
};

export const TOOLS: readonly ToolSpec[] = [
  project,
  next,
  list,
  get,
  context,
  create,
  update,
  claim,
  release,
  checkpoint,
  block,
  comment,
  complete,
  review,
  plan,
  schedule,
  sprint,
  standup,
  brain,
];

/**
 * What updatedInput may carry back. From v2.1.86 to v2.1.206 Claude Code wanted the input
 * back with every allow; now it may be left out, and a large one is (docs/VERIFIED.md).
 */
const ECHO_LIMIT = 40_000;

const askFields = inputJsonSchema(runAsk).properties ?? {};

/**
 * The approval bridge (D8, D-107): the tool `--permission-prompt-tool` names in a guarded
 * run. The agent's CLI calls it, not the model, when the run's rules do not decide whether a
 * tool may be used, and reads the answer as JSON: allow, or deny with a message.
 */
const permission: ToolSpec = {
  name: 'clara_permission',
  title: 'Ask a person to allow a tool',
  description:
    'Asks a person whether this run may use a tool its rules do not allow, and waits for the answer: up to ten minutes, then it is denied. Your agent CLI calls this for you when it needs to; calling it yourself only asks the same question.',
  operations: [runAsk],
  input: {
    type: 'object',
    properties: {
      tool_name: { ...askFields.tool_name },
      input: { ...askFields.input },
      tool_use_id: { ...askFields.tool_use_id },
    },
    required: ['tool_name'],
  },
  inRun: true,
  async run(call, args) {
    // A refusal reaches the agent's CLI as a denial too (mcp/server.ts).
    const answer = await call(runAsk, args);
    if (!answer.allow) {
      return JSON.stringify({ behavior: 'deny', message: forAgents(answer.message) });
    }
    const input = args.input;
    const echo =
      typeof input === 'object' && input !== null && JSON.stringify(input).length < ECHO_LIMIT;
    return JSON.stringify({ behavior: 'allow', ...(echo && { updatedInput: input }) });
  },
};

/** The tools a dispatched run's server offers on top of TOOLS. */
export const RUN_TOOLS: readonly ToolSpec[] = [permission];

/** What a tool takes, as JSON Schema. */
export function toolInput(tool: ToolSpec): JsonSchemaObject {
  if (tool.input !== undefined) return tool.input;
  const [only] = tool.operations;
  if (only === undefined || tool.operations.length > 1) {
    throw new Error(`${tool.name} runs more than one operation, so it needs its own input.`);
  }
  return inputJsonSchema(only);
}

/** True when every operation the tool runs only reads. */
export function readsOnly(tool: ToolSpec): boolean {
  return tool.operations.every((op) => op.readOnly);
}

/** The tool for each command a hint may name. A command not here has no tool. */
const TOOL_FOR_COMMAND: Record<string, string> = {
  status: 'clara_project',
  next: 'clara_next',
  list: 'clara_list',
  show: 'clara_get',
  context: 'clara_context',
  add: 'clara_create',
  edit: 'clara_update',
  claim: 'clara_claim',
  release: 'clara_release',
  checkpoint: 'clara_checkpoint',
  block: 'clara_block',
  comment: 'clara_comment',
  complete: 'clara_complete',
  approve: 'clara_review',
  'request-changes': 'clara_review',
  standup: 'clara_standup',
};

const TICKET_ID = /^(?:[A-Za-z][A-Za-z0-9]{1,7}-)?[0-9]+$/;

/**
 * A hint written for the command line, reworded for an agent on MCP: "`clara claim GEN-12`"
 * becomes "`clara_claim` on GEN-12". An agent that ran the command in its shell instead would
 * act under the name of the person whose machine it is. Commands with no tool, such as
 * `clara verify`, are left as they are: an agent runs those in the repository.
 */
export function forAgents(text: string): string {
  return text.replace(/`clara ([a-z-]+)((?: [^`]*)?)`/g, (whole, command: string, rest: string) => {
    const words = rest
      .trim()
      .split(/\s+/)
      .filter((word) => word !== '');
    let tool = TOOL_FOR_COMMAND[command];
    if (command === 'sprint' && words[0] === 'show') {
      tool = 'clara_sprint';
      words.shift();
    } else if (command === 'release' && /^(?:list|create|ship|show)$/.test(words[0] ?? '')) {
      tool = undefined;
    }
    if (tool === undefined) return whole;
    const verdict =
      command === 'approve'
        ? ' with verdict approve'
        : command === 'request-changes'
          ? ' with verdict request_changes'
          : '';
    let on = '';
    if (command === 'list' && words.length > 0) {
      const archived = words.includes('--archived');
      const query = words.filter((word) => word !== '--archived').join(' ');
      on = [
        query === '' ? undefined : ` with query \`${query}\``,
        archived ? `${query === '' ? ' with' : ' and'} archived: true` : undefined,
      ]
        .filter((part) => part !== undefined)
        .join('');
    } else if (words.length > 0) {
      const [first = '', ...more] = words;
      const target = TICKET_ID.test(first) || (tool === 'clara_sprint' && more.length === 0);
      const rest = target ? more : words;
      on = [
        target ? ` on ${first}` : '',
        rest.length === 0
          ? ''
          : verdict === ''
            ? ` (${rest.join(' ')})`
            : ` with note ${rest.join(' ')}`,
      ].join('');
    }
    return `\`${tool}\`${verdict}${on}`;
  });
}
