/**
 * The JSON Schema of an operation's input, as the doors read it. The command line turns its
 * fields into flags and the MCP server offers it as a tool's input, so each field carries a
 * description written once here: the CLI help, the MCP tool list and `docs/CLI.md` all say
 * the same thing about `--depends-on`. A description says what the value means, never how
 * one door spells it: the command line adds that commas separate a list and `none` clears a
 * field, while over MCP a list is an array and `null` clears.
 */
import { z } from 'zod';
import type { AnyOperation } from './registry.js';

/** What a field means, by its name. Most fields mean the same thing in every operation. */
const FIELDS: Record<string, string> = {
  id: 'The ticket: 12, gen-12 or GEN-12.',
  title: 'One line saying what the work is.',
  type: 'epic, story, task, bug, chore or spike.',
  priority: 'p0 is the most urgent, p3 the least.',
  status: 'Where the ticket starts: backlog or todo.',
  points: 'An estimate of size.',
  estimate_minutes: 'Optional planned human work in whole minutes; not story points.',
  minutes: 'The human-confirmed duration in whole minutes.',
  revision: 'The current immutable event revision of the work log.',
  request_id: 'A unique retry key; reuse it only for the same request.',
  timezone: 'IANA board report timezone, such as America/New_York.',
  confirm: 'Explicitly confirm discarding a timer.',
  confirm_long: 'Confirm a timer that spans more than 24 hours.',
  assignee: 'A person by name, or an agent as agent:<name>.',
  labels: 'Labels, such as auth or billing.',
  add_labels: 'Labels to add.',
  remove_labels: 'Labels to remove.',
  epic: 'The epic this belongs to.',
  parent: 'The ticket this is a part of.',
  sprint: 'The sprint: 3 or S3.',
  release: 'The release, such as v0.3.0.',
  depends_on: 'Tickets that must be done first.',
  due: 'The due date, YYYY-MM-DD.',
  description: 'What the work is and why, in Markdown.',
  criteria: 'Acceptance criteria, one sentence each.',
  body: 'The whole Markdown body of the ticket, replacing what is there.',
  branch: 'The git branch with the work.',
  pr: 'The pull request: a number or a URL.',
  effort: 'How hard Claude thinks on it: low, medium, high, xhigh or max. `clara start` uses it.',
  commit: 'The commit with the work.',
  to: 'The status: backlog, todo, in_progress, blocked, in_review or done.',
  note: 'A note for the log, in a sentence or two.',
  reason: 'What is in the way.',
  question: 'The question a person must answer before the work can go on.',
  answer: 'The answer to the question the ticket is blocked on.',
  text: 'The comment, in Markdown. Mention people with @name.',
  handoff: 'Where the work stands, for whoever picks it up next.',
  done: 'Numbers of the acceptance criteria that are now met.',
  undone: 'Numbers of the acceptance criteria that are no longer met.',
  summary: 'What was done, in a sentence or two, for the reviewer.',
  kind: 'depends_on, relates or duplicates.',
  target: 'The other ticket.',
  before: 'Put it just above this ticket.',
  after: 'Put it just below this ticket.',
  position: 'top or bottom of the backlog.',
  query: 'A query, such as status:todo label:auth. See docs/QUERY.md.',
  archived: 'Look at archived tickets too.',
  limit: 'At most this many.',
  name: 'The name.',
  goal: 'What the sprint is for, in one sentence.',
  start: 'The first day, YYYY-MM-DD.',
  end: 'The last day, YYYY-MM-DD.',
  notes: 'Notes on the sprint, in Markdown.',
  into: 'The sprint that gets the unfinished tickets. Without it they go back to the backlog.',
  date: 'The planned day, YYYY-MM-DD.',
  layout: 'board or list.',
  group_by: 'epic, assignee or priority.',
  ticket: 'Only events on this ticket.',
  actor: 'Only events by this person or agent.',
  key: 'The setting, with dots: review.mode or wip_limits.in_progress.',
  value: 'The new value. Numbers, true, false and JSON are read as such; anything else is text.',
  unset: 'Remove the setting.',
  dry_run: 'Say what would change, and change nothing.',
  people: 'The people on the team.',
  checks: 'The commands that must pass before work is reviewed.',
  setup: 'The commands a run makes first in its worktree, such as npm ci.',
  results: 'The result of each check.',
  run: 'The run: its id, a ULID.',
  tool_name: 'The tool the agent wants to use, such as Bash or WebFetch.',
  input: 'What the agent wants to do with the tool: its arguments.',
  tool_use_id: 'The id the agent gave this use of the tool.',
  allow: 'True to let the agent go ahead, false to deny it.',
  ask: 'The question to answer: its id, a ULID. The oldest still waiting when left out.',
  agent: 'The agent, by the name of its profile, such as claude.',
  adapter: 'The adapter that starts the agent, such as claude.',
  model: 'The model the agent was told to use.',
  resumes: "True when the run carries on the session of the ticket's last run.",
  purpose: 'Why the run exists: work on the ticket (the default), or review of work handed in.',
  outcome:
    'How the run ended. A work run: review or blocked. A review run: approved, changes or commented. Either: failed, limit, stopped or crashed.',
  duration_s: 'How long the run took, in seconds.',
  cost_usd: 'What the agent reported spending, in US dollars.',
  attempts: 'How many times the agent was started or resumed.',
  template:
    'A ticket template in .clara/templates, by name, such as bug. The ticket starts with its type, priority, points, labels, epic, release and body; what is given here wins, and labels and criteria are added to its own.',
};

/** Where an operation means something narrower than the shared wording. */
const OVERRIDES: Record<string, string> = {
  'ticket.create.model':
    'The Claude model to work on it with: haiku, sonnet, opus, fable or a claude- model id. `clara start` uses it.',
  'ticket.update.model':
    'The Claude model to work on it with: haiku, sonnet, opus, fable or a claude- model id. `clara start` uses it.',
  'session.open.refine':
    'True to run `clara refine` for the ticket instead of a chat: its rewrite comes back as a plan to review.',
  'session.list.ticket': 'Only the chats on this ticket.',
  'session.list.live': 'Only the chats open now.',
  'session.list.limit': 'At most this many chats.',
  'session.begin.chat': 'The chat: its id, a ULID.',
  'session.begin.role': 'ticket for a chat started on one ticket; board for any other.',
  'session.begin.id': 'The ticket the chat works on.',
  'session.begin.model':
    'The model the chat runs on: haiku, sonnet, opus, fable or a claude- model id.',
  'session.begin.effort': 'How hard the chat thinks: low, medium, high, xhigh or max.',
  'session.begin.claude_session':
    "The agent's own session id, a UUID Clara chose, which the chat is carried on by: Claude Code's or Copilot's.",
  'session.begin.cwd': 'The folder the chat works in.',
  'session.begin.branch': 'The git branch the chat works on.',
  'session.begin.host': 'The machine the chat runs on.',
  'session.begin.pid': 'The process that keeps the chat open.',
  'session.begin.resumes': "True when the chat carries on the ticket's last chat.",
  'session.end.chat': 'The chat: its id, a ULID.',
  'session.end.exit_code': 'How the process that kept the chat open exited.',
  'project.init.key': 'The ticket prefix, 2 to 8 letters or digits: GEN makes GEN-1.',
  'project.init.name': 'The project name.',
  'project.init.agent':
    'The agent tickets nobody is assigned go to, written as one routing rule, such as claude.',
  'project.init.on_approve':
    'What approving a ticket lands: pr opens a pull request on origin, merge merges into this checkout, none lands nothing.',
  'project.init.private':
    "Keep the board on this machine: sets brain.private, and the CLI adds the board's folder to the repository's .gitignore.",
  'project.init.template':
    'A project template: web, library, cli or hackathon. It sets starting work-in-progress limits and writes ticket templates and views; hackathon also adds an epic and its stories for a 48-hour build.',
  'ticket.create.type':
    "epic, story, task, bug, chore or spike. Default: the template's type, or task.",
  'ticket.create.priority':
    "p0 is the most urgent, p3 the least. Default: the template's priority, or p2.",
  'ticket.create.description':
    "What the work is and why, in Markdown. With a template, it replaces the template's opening text and keeps its sections.",
  'release.create.id': 'The release name as it appears in ids, such as v0.3.0.',
  'release.create.name': 'A longer name, such as "Sign-in".',
  'release.ship.id': 'The release, such as v0.3.0.',
  'sprint.create.name': 'The sprint name, such as "Sign-in week".',
  'sprint.update.id': 'The sprint: 3 or S3.',
  'sprint.update.name': 'The new sprint name.',
  'sprint.start.id': 'The sprint: 3 or S3.',
  'sprint.close.id': 'The sprint: 3 or S3. Default: the active sprint.',
  'sprint.show.id': 'The sprint: 3 or S3. Default: the active sprint.',
  'view.save.name':
    'The view name: letters, digits, dots, dashes and underscores, starting and ending with a letter or digit.',
  'view.save.query': 'The query the view runs. See docs/QUERY.md.',
  'view.delete.name': 'The view to delete.',
  'ticket.update.title': 'A new title.',
  'ticket.update.labels': 'Replace every label with these.',
  'ticket.release.note': 'Why you let it go, for whoever picks it up.',
  'ticket.approve.note': 'A note for the log.',
  'ticket.request_changes.note': 'What must change, so the next attempt gets it right.',
  'ticket.reject.note': 'Why the work is not wanted.',
  'run.finish.input_tokens': 'The tokens the agent reported reading, when it reports them.',
  'run.finish.output_tokens': 'The tokens the agent reported writing, when it reports them.',
  'run.finish.reason': 'Why the run ended as it did, when it did not end in review.',
  'run.answer.id': 'The ticket the run is working on: 12, gen-12 or GEN-12.',
  'run.answer.note': 'A word for the agent: why it is denied, or what to watch for.',
  'run.list.ticket': 'Only the runs of this ticket: 12, gen-12 or GEN-12.',
  'run.list.limit': 'At most this many runs, newest first. Default 20.',
  'run.get.from':
    'The first event to show, counted from 0: the next of the last answer. Default 0.',
  'ticket.list.query': 'A query, such as status:todo assignee:me. See docs/QUERY.md.',
  'ticket.next.limit': 'How many tickets to suggest, best first. Default 1.',
  'activity.list.limit': 'How many events, newest first. Default 50.',
  'ticket.context.budget':
    'How much board text to gather, in characters (about four to a token). Default 16000.',
  'project.standup.since':
    'How far back to look for finished work: 90m, 24h, 3d or 1w. Default 24h.',
  'insights.flow.days': 'How many days to look back over, today included. Default 28.',
  'insights.work.days': 'How many days to look back over, today included. Default 28.',
  'insights.forecast.sprint':
    'The sprint whose work is left: 3 or S3. Default: the active sprint, unless a query is given.',
  'insights.forecast.query':
    'Only the open tickets this query matches, such as epic:GEN-4. See docs/QUERY.md.',
  'insights.forecast.history_days':
    'How many past days, today included, the pace is drawn from. Default 28.',
  'insights.forecast.trials': 'How many futures to simulate, 100 to 100000. Default 10000.',
  'insights.forecast.seed':
    'The seed of the random draws: the same log, seed and day give the same dates. Default 1.',
  'insights.scorecard.since':
    'Only hand-ins and runs this recent: 90m, 24h, 3d or 1w. Default: all of them.',
  'plan.propose.summary': 'A paragraph: what the plan builds, and in what order.',
  'plan.propose.epics':
    'New epics: each with a ref of your own (E1), a title, a description and labels.',
  'plan.propose.stories':
    'New stories: each with a ref (S1), a title starting with a verb, a description, acceptance criteria, points, priority, labels, its epic, what it depends on and its sprint.',
  'plan.propose.sprints':
    'The suggested sprints, in order, each with a name and a goal; a story names one by its number, from 1.',
  'plan.propose.changes':
    'Changes to tickets on the board: a new title or description, criteria and labels to add, new points, and why.',
  'plan.propose.obsolete': 'Tickets on the board the idea no longer needs, each with why.',
  'plan.propose.risks': 'What could go wrong, one sentence each.',
  'plan.propose.questions': 'What a person must decide, one question each.',
  'plan.list.status': 'Only the plans in review, applied or discarded. Default: all of them.',
  'plan.edit.type': 'story, task, bug, chore or spike.',
  'plan.edit.description': 'The new description, in Markdown.',
  'plan.edit.criteria':
    'Acceptance criteria, one sentence each, replacing the ones there; for a change, the ones it adds.',
  'plan.edit.labels': 'Replace every label with these.',
  'plan.edit.epic': 'The epic it belongs to: a ref in the plan, or an epic on the board.',
  'plan.edit.depends_on':
    'What it waits for, replacing what is there: refs in the plan, or tickets on the board.',
  'plan.edit.sprint': 'The suggested sprint it goes in, by its number in the plan, from 1.',
  'plan.edit.reason': 'Why the ticket changes, or is no longer needed.',
  'board.at.at':
    'The moment: a date, meaning the end of that day in UTC, or a time with a zone, such as 2026-11-12T15:00:00Z.',
  'knowledge.list.kind': 'Only playbooks, or only decisions. Default: both.',
  'knowledge.list.status': 'Only drafts, or only accepted notes. Default: both.',
  'knowledge.get.kind': 'playbook or decision.',
  'knowledge.get.name': 'The file name without .md, such as send-email.',
  'knowledge.propose.kind':
    'playbook: how to do something in this project. decision: a choice that was made, and why.',
  'knowledge.propose.title': 'One line saying what the note is about.',
  'knowledge.propose.body':
    'The note, in Markdown. Short and specific: what to do or what was decided, and why.',
  'knowledge.propose.name':
    'The file name without .md: letters, digits, dots, dashes and underscores. Default: made from the title.',
  'knowledge.propose.labels':
    'Labels it bears on: tickets with one of them get the note in their context.',
  'knowledge.propose.tickets':
    'Tickets and epics it is about, and the work under them: 12, gen-12 or GEN-12.',
  'knowledge.propose.files':
    'Paths in the repository it is about: a file, a folder ending in /, or a pattern with * and **, such as src/**/*.test.ts.',
  'knowledge.accept.kind': 'playbook or decision.',
  'knowledge.accept.name': 'The file name without .md, such as send-email.',
  'knowledge.reject.kind': 'playbook or decision.',
  'knowledge.reject.name': 'The file name without .md, such as send-email.',
  'knowledge.reject.reason': 'Why it is not wanted, for the log.',
};

/** The description of one input field of an operation. */
export function describeField(operation: string, field: string): string | undefined {
  return OVERRIDES[`${operation}.${field}`] ?? FIELDS[field];
}

export interface JsonSchemaObject {
  type?: string;
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  [key: string]: unknown;
}

const cache = new WeakMap<AnyOperation, JsonSchemaObject>();

/** The JSON Schema of what an operation takes, with every field described. */
export function inputJsonSchema(operation: AnyOperation): JsonSchemaObject {
  const known = cache.get(operation);
  if (known !== undefined) return known;
  const schema = z.toJSONSchema(operation.input, {
    io: 'input',
    unrepresentable: 'any',
  }) as JsonSchemaObject;
  delete schema.$schema;
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    const text = describeField(operation.name, key);
    if (text !== undefined && field.description === undefined) field.description = text;
  }
  cache.set(operation, schema);
  return schema;
}
