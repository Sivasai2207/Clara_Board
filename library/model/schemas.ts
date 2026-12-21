/**
 * Validation for everything Clara reads from a file. The public types are the hand-written
 * interfaces in `types.ts`; the schemas here are checked at compile time to produce exactly
 * those shapes, so the two cannot drift (DECISIONS D-018). The JSON Schemas Clara publishes
 * are generated from these same objects.
 *
 * Reading is lenient where a person might reasonably leave something out (a missing type is
 * a task, a missing list is empty). Writing is always complete and in a fixed order.
 */
import { z } from 'zod';
import { ULID } from '../env.js';
import { FORMAT_VERSION } from '../version.js';
import { ACTOR, AGENT_NAME, ASSIGNEE, PERSON_NAME, SLUG } from './ids.js';
import type {
  AgentProfile,
  Config,
  Event,
  Note,
  Release,
  Sprint,
  Ticket,
  TicketLinks,
  TicketTemplate,
  View,
} from './types.js';
import {
  CHAT_AGENTS,
  EFFORTS,
  LAND_PER,
  NOTE_STATUSES,
  NOTIFY_FORMATS,
  ON_APPROVE,
  PERMISSION_PROFILES,
  PRIORITIES,
  RELEASE_STATUSES,
  REVIEW_MODES,
  RUNTIMES,
  SPRINT_STATUSES,
  STATUSES,
  TICKET_TYPES,
} from './types.js';
import {
  AGENT_MODEL,
  BRANCH,
  DATE,
  isTimestamp,
  LABEL,
  MODEL,
  PROTOTYPE_KEYS,
  PULL_REQUEST,
  SINGLE_LINE,
  TIMESTAMP_PATTERN,
} from './values.js';

// ---------------------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------------------

export const ticketIdSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,7}-[1-9][0-9]{0,8}$/, 'must be a ticket id such as GEN-12');

export const sprintIdSchema = z
  .string()
  .regex(/^S[1-9][0-9]{0,5}$/, 'must be a sprint id such as S3');

export const slugSchema = z
  .string()
  .regex(
    SLUG,
    'must be 1 to 64 letters, digits, dots, dashes and underscores, start and end with a letter or digit, have no "..", and not be a name Windows reserves, such as CON',
  );

export const agentNameSchema = z
  .string()
  .regex(
    AGENT_NAME,
    'must be an agent name: 1 to 40 lower-case letters, digits, dots, dashes and underscores, starting and ending with a letter or digit, with no ".."',
  );

export const personNameSchema = z
  .string()
  .regex(PERSON_NAME, "must be a person's name with no spaces, such as sherwin");

/** The schemas' pattern is a little stricter than Clara; see {@link TIMESTAMP_PATTERN}. */
export const timestampSchema = z
  .string()
  .refine(isTimestamp, 'must be a date and time with a zone, such as 2026-11-16T18:02:11Z')
  .meta({ pattern: TIMESTAMP_PATTERN.source });

export const dateSchema = z.string().regex(DATE, 'must be a date such as 2026-12-01');

/** A person's name or `agent:<name>`. Never `system`, which only automation uses. */
export const assigneeSchema = z
  .string()
  .regex(ASSIGNEE, 'must be a person\'s name or "agent:<name>"');

/** Who did something: a person's name, `agent:<name>` or `system`. */
export const actorSchema = z
  .string()
  .regex(ACTOR, 'must be a person\'s name, "agent:<name>" or "system"');

// Lengths count characters, not UTF-16 units: zod counts code points, as JSON Schema does, and
// a test of emoji at each limit holds the two equal.
export const titleSchema = z
  .string()
  .min(1, 'must not be empty')
  .max(200, 'must be at most 200 characters')
  .regex(SINGLE_LINE, 'must be a single line with no space at either end');

export const labelSchema = z
  .string()
  .regex(LABEL, 'must be 1 to 49 letters, digits, spaces or . _ / + # : - and no comma');

export const pointsSchema = z
  .number()
  .min(0, 'must not be negative')
  .max(1000, 'must be at most 1000');

/** See `rules/rank.ts`. The empty rank sorts first; ties fall back to the ticket number. */
export const rankSchema = z.string().regex(/^[0-9a-z]{0,64}$/, 'must be a rank string');

export const branchSchema = z.string().regex(BRANCH, 'must be a plain git branch name');

export const pullRequestSchema = z
  .string()
  .regex(PULL_REQUEST, 'must be a pull request number or its https address');

export const modelSchema = z
  .string()
  .regex(MODEL, 'must be haiku, sonnet, opus, fable or a claude- model id');

/** The model of a chat on any agent (D-169): Claude Code's, or another agent's own name. */
export const chatModelSchema = z
  .string()
  .regex(AGENT_MODEL, 'must be a model name of letters, digits and . _ : / -');

export const chatAgentSchema = z.enum(CHAT_AGENTS);

export const effortSchema = z.enum(EFFORTS);

/**
 * A repository a ticket's work is in (D-165): a name such as `api` or `acme/api`, or its https
 * address. Shown to the person and the agent; Clara never clones or opens it.
 */
export const repoSchema = z
  .string()
  .max(300, 'must be at most 300 characters')
  .regex(
    /^(?:https:\/\/[!-~]+|[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?)$/,
    'must be a repository name such as acme/api, or its https address',
  );

/** Free text kept in front matter: a blocker's reason, a sprint goal. */
export const noteSchema = z.string().max(4000, 'must be at most 4000 characters');

/** The reason a person gave for a change, kept in its event (D-161). */
export const whySchema = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(500, 'must be at most 500 characters')
  .describe('Why the change was made, in the words of the person who asked for it.');

// ---------------------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------------------

const linksShape = {
  relates: z.array(ticketIdSchema).default([]),
  duplicates: z.array(ticketIdSchema).default([]),
};

/**
 * Where a ticket came from, when Clara made it from something else: `routine:<name>/<date>`
 * for a routine's occurrence, `<source>:<id>` for an imported ticket. Clara reads it to make each
 * one ticket once, never twice.
 */
export const originSchema = z
  .string()
  .max(300, 'must be at most 300 characters')
  .regex(/^[a-z][a-z0-9-]{0,31}:[!-~]+$/, 'must be a source and an id, such as jira:ABC-12');

const ticketShape = {
  id: ticketIdSchema,
  title: titleSchema,
  type: z.enum(TICKET_TYPES).default('task'),
  status: z.enum(STATUSES).default('backlog'),
  priority: z.enum(PRIORITIES).default('p2'),
  points: pointsSchema.optional(),
  estimate_minutes: z.number().int().min(1).max(1000000).optional(),
  assignee: assigneeSchema.optional(),
  labels: z.array(labelSchema).default([]),
  epic: ticketIdSchema.optional(),
  parent: ticketIdSchema.optional(),
  sprint: sprintIdSchema.optional(),
  release: slugSchema.optional(),
  depends_on: z.array(ticketIdSchema).default([]),
  links: z.object(linksShape).prefault({}),
  due: dateSchema.optional(),
  rank: rankSchema.default(''),
  branch: branchSchema.optional(),
  pr: pullRequestSchema.optional(),
  model: modelSchema.optional(),
  effort: effortSchema.optional(),
  repos: z.array(repoSchema).max(20).optional(),
  blocked_reason: noteSchema.optional(),
  blocked_question: noteSchema.optional(),
  origin: originSchema.optional(),
  created: timestampSchema,
  updated: timestampSchema.optional(),
  started: timestampSchema.optional(),
  completed: timestampSchema.optional(),
  refined: timestampSchema.optional(),
};

/** The front matter of a ticket file. */
export const ticketFrontSchema = z.object(ticketShape);

/** What the schema yields: a ticket without its body, where `updated` may still be missing. */
export type TicketFront = Omit<Ticket, 'body' | 'extra' | 'updated'> & { updated?: string };

// ---------------------------------------------------------------------------------------
// Ticket templates
// ---------------------------------------------------------------------------------------

/**
 * The fields a ticket template may set: a ticket's own, with the same rules, less those that
 * belong to one ticket only (its id, title, status, place, links, work and dates).
 */
const templateShape = {
  type: z.enum(TICKET_TYPES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  points: pointsSchema.optional(),
  labels: z.array(labelSchema).max(50).default([]),
  epic: ticketIdSchema.optional(),
  release: slugSchema.optional(),
};

/** The front matter of a ticket template file. */
export const templateFrontSchema = z.object(templateShape);
export type TemplateFront = Omit<TicketTemplate, 'name' | 'body' | 'extra'>;

// ---------------------------------------------------------------------------------------
// Sprints, releases, agents, views
// ---------------------------------------------------------------------------------------

const sprintShape = {
  id: sprintIdSchema,
  name: titleSchema,
  goal: noteSchema.optional(),
  status: z.enum(SPRINT_STATUSES).default('planned'),
  start: dateSchema.optional(),
  end: dateSchema.optional(),
  started: timestampSchema.optional(),
  closed: timestampSchema.optional(),
  commitment: z.object({ tickets: z.array(ticketIdSchema), points: z.number().min(0) }).optional(),
  result: z
    .object({
      done: z.array(ticketIdSchema),
      points: z.number().min(0),
      returned: z.array(ticketIdSchema),
    })
    .optional(),
  created: timestampSchema,
};

export const sprintFrontSchema = z.object(sprintShape);
export type SprintFront = Omit<Sprint, 'body' | 'extra'>;

const releaseShape = {
  id: slugSchema,
  name: titleSchema.optional(),
  status: z.enum(RELEASE_STATUSES).default('planned'),
  date: dateSchema.optional(),
  released: timestampSchema.optional(),
  created: timestampSchema,
};

export const releaseFrontSchema = z.object(releaseShape);
export type ReleaseFront = Omit<Release, 'body' | 'extra'>;

/**
 * A path in the repository a note is about: a file, a folder ending in `/`, or a pattern where
 * `*` stands for any part of one name and `**` for any number of folders. Relative, with no
 * `..` and no backslash.
 */
export const pathPatternSchema = z
  .string()
  .min(1, 'must not be empty')
  .max(200, 'must be at most 200 characters')
  .regex(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\0-\x1f\x7f]+$/,
    'must be a path inside the repository, such as src/email/ or src/**/*.test.ts, with no .. and no backslash',
  );

const noteShape = {
  title: titleSchema,
  // A person who writes a note by hand has accepted it; what agents propose is written as a
  // draft by the operation.
  status: z.enum(NOTE_STATUSES).default('accepted'),
  labels: z.array(labelSchema).max(20).default([]),
  tickets: z.array(ticketIdSchema).max(50).default([]),
  files: z.array(pathPatternSchema).max(50).default([]),
  proposed_by: actorSchema.optional(),
  created: timestampSchema.optional(),
  accepted: timestampSchema.optional(),
  accepted_by: actorSchema.optional(),
};

export const noteFrontSchema = z.object(noteShape);
export type NoteFront = Omit<Note, 'kind' | 'name' | 'body' | 'extra'>;

const agentShape = {
  name: agentNameSchema,
  adapter: slugSchema,
  model: z.string().min(1).max(100).nullable().default(null),
  runtime: z.enum(RUNTIMES).default('local'),
  max_parallel: z.number().int().min(1).max(32).default(1),
  permissions: z.enum(PERMISSION_PROFILES).default('guarded'),
  command: z.string().trim().min(1).max(2000).optional(),
};

export const agentFrontSchema = z.object(agentShape);
export type AgentFront = Omit<AgentProfile, 'body' | 'extra'>;

const viewShape = {
  name: slugSchema,
  query: z.string().max(2000),
  layout: z.enum(['board', 'list']).default('board'),
  group_by: z.enum(['epic', 'assignee', 'priority']).optional(),
};

export const viewSchema = z.object(viewShape);
export type ViewFront = Omit<View, 'extra'>;

// ---------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------

const eventShape = {
  v: z.literal(1),
  id: z.string().regex(ULID, 'must be a ULID'),
  ts: timestampSchema,
  actor: actorSchema,
  kind: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'must be a lower-case word'),
  ticket: ticketIdSchema.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
};

/** One line of the activity log. Unknown kinds are accepted: newer versions add kinds. */
export const eventSchema = z.object(eventShape);

// ---------------------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------------------

const checkShape = {
  name: slugSchema,
  run: z.string().min(1, 'must not be empty').max(2000),
  timeout_s: z
    .number('must be a number of seconds')
    .int('must be a whole number of seconds')
    .min(1, 'must be 1 to 86400 seconds')
    .max(86_400, 'must be 1 to 86400 seconds')
    .default(600),
};

/** A command that must pass before work is reviewed: `{ name: 'test', run: 'npm test' }`. */
export const checkSchema = z.strictObject(checkShape);

const routeShape = {
  when: z.string().max(2000).optional(),
  agent: agentNameSchema,
  model: z.string().min(1).max(100).optional(),
};

const notifyShape = {
  on: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'must be an event name')).min(1),
  webhook: z
    .string()
    .regex(
      /^(?:env:[A-Za-z_][A-Za-z0-9_]*|https?:\/\/[^\s<>"'`\\]{1,2000})$/u,
      'must be a web address, or env:NAME to read it from the environment',
    ),
  format: z.enum(NOTIFY_FORMATS).default('json'),
};

const routineShape = {
  name: slugSchema,
  every: z
    .string()
    .regex(
      /^(?:daily|weekly:(?:mon|tue|wed|thu|fri|sat|sun)|monthly:(?:[1-9]|1[0-9]|2[0-8]))$/,
      'must be daily, weekly:<day> such as weekly:mon, or monthly:<1 to 28>',
    ),
  title: titleSchema,
  type: z.enum(TICKET_TYPES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  labels: z.array(labelSchema).optional(),
  body: z.string().max(20_000).optional(),
  assignee: assigneeSchema.optional(),
};

const reviewShape = {
  mode: z.enum(REVIEW_MODES).default('human'),
  reviewer: agentNameSchema.nullable().default(null),
  /** A ticket in review whose pull request is merged on GitHub is approved (D-162). */
  merged_pr_approves: z.boolean().optional(),
};

const conductorShape = {
  max_parallel: z.number().int().min(1).max(32).default(3),
  max_minutes: z.number().positive().max(1440).default(45),
  max_attempts: z.number().int().min(1).max(10).default(2),
  max_turns: z.number().int().min(1).max(10_000).default(100),
  max_budget_usd: z.number().min(0.01).max(1000).default(5),
  daily_budget_usd: z.number().min(0).default(20),
  base_branch: branchSchema.default('main'),
  setup: z.array(z.string().min(1).max(2000)).default([]),
  on_approve: z.enum(ON_APPROVE).default('pr'),
  land_per: z.enum(LAND_PER).optional(),
};

const routerShape = {
  command: z.string().min(1).max(2000).nullable().default(null),
};

const automationsShape = {
  epic_auto_done: z.boolean().default(true),
  flag_stale: z.boolean().default(true),
  sprint_digest: z.boolean().default(true),
};

/**
 * A pattern for the repository's own documents the brain reads (D-170), from the top of the
 * repository: `docs/**\/*.md`. It never climbs out or starts at the root of the disk.
 */
export const sourceGlobSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (glob) =>
      !glob.startsWith('/') &&
      !glob.includes('\\') &&
      glob.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    'must be a pattern inside the repository, such as docs/**/*.md',
  );

const brainShape = {
  sources: z.array(sourceGlobSchema).max(50).optional(),
  // False keeps a hand-in from writing its conversation note in `conversations/` (D-171).
  remember: z.boolean().optional(),
  // True keeps the board on this machine: the repository's .gitignore names its folder.
  private: z.boolean().optional(),
};

const configShape = {
  // A newer format is refused before this schema is consulted (UNSUPPORTED_VERSION); the bound
  // tells an editor the same.
  version: z.number().int().min(1).max(FORMAT_VERSION),
  key: z
    .string()
    .regex(/^[A-Z][A-Z0-9]{1,7}$/, 'must be 2 to 8 capital letters or digits, such as GEN'),
  name: titleSchema,
  people: z.array(personNameSchema).default([]),
  // Sections are loose on purpose: a key added by a newer Clara survives a rewrite by an
  // older one instead of being dropped.
  review: z.looseObject(reviewShape).prefault({}),
  checks: z.array(z.looseObject(checkShape)).default([]),
  conductor: z.looseObject(conductorShape).prefault({}),
  routing: z.array(z.looseObject(routeShape)).default([]),
  router: z.looseObject(routerShape).prefault({}),
  wip_limits: z
    .partialRecord(
      z.enum(STATUSES),
      z
        .number('must be a number of tickets')
        .int('must be a whole number of tickets')
        .min(1, 'must be at least 1 ticket'),
    )
    .default({}),
  stale_after_minutes: z
    .number('must be a number of minutes')
    .positive('must be more than 0 minutes')
    .max(525_600, 'must be at most 525600 minutes, a year')
    .default(120),
  git: z.looseObject({ auto_commit: z.boolean().default(false) }).prefault({}),
  notify: z.array(z.looseObject(notifyShape)).default([]),
  automations: z.looseObject(automationsShape).prefault({}),
  routines: z.array(z.looseObject(routineShape)).default([]),
  // Absent from a config written before it existed, and written only once set.
  brain: z.looseObject(brainShape).optional(),
};

/** `config.json` without the keys Clara does not know (those are kept separately). */
export const configSchema = z.object(configShape);
export type ConfigFront = Omit<Config, 'extra'>;

// ---------------------------------------------------------------------------------------
// Compile-time proof that the schemas and the hand-written interfaces agree
// ---------------------------------------------------------------------------------------

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
/** The schema yields at least the interface. Used where loose sections add an index signature. */
type Yields<A, B> = [A] extends [B] ? true : false;

/** If one of these lines stops compiling, a schema and its interface have drifted apart. */
export type SchemaProofs = [
  Assert<Same<z.output<typeof ticketFrontSchema>, TicketFront>>,
  Assert<Same<z.output<z.ZodObject<typeof linksShape>>, TicketLinks>>,
  Assert<Same<z.output<typeof sprintFrontSchema>, SprintFront>>,
  Assert<Same<z.output<typeof releaseFrontSchema>, ReleaseFront>>,
  Assert<Same<z.output<typeof noteFrontSchema>, NoteFront>>,
  Assert<Same<z.output<typeof templateFrontSchema>, TemplateFront>>,
  Assert<Same<z.output<typeof agentFrontSchema>, AgentFront>>,
  Assert<Same<z.output<typeof viewSchema>, ViewFront>>,
  Assert<Same<z.output<typeof eventSchema>, Omit<Event, 'kind'> & { kind: string }>>,
  Assert<Yields<z.output<typeof configSchema>, ConfigFront>>,
];

/** The keys of each file kind in the order Clara writes them. */
export const TICKET_KEYS = Object.keys(ticketShape) as (keyof typeof ticketShape)[];
export const SPRINT_KEYS = Object.keys(sprintShape) as (keyof typeof sprintShape)[];
export const RELEASE_KEYS = Object.keys(releaseShape) as (keyof typeof releaseShape)[];
export const NOTE_KEYS = Object.keys(noteShape) as (keyof typeof noteShape)[];
export const TEMPLATE_KEYS = Object.keys(templateShape) as (keyof typeof templateShape)[];
/** A ticket's keys that a template may not set: each ticket has its own. */
export const TICKET_ONLY_KEYS: readonly string[] = TICKET_KEYS.filter(
  (key) => !(TEMPLATE_KEYS as readonly string[]).includes(key),
);
export const AGENT_KEYS = Object.keys(agentShape) as (keyof typeof agentShape)[];
export const VIEW_KEYS = Object.keys(viewShape) as (keyof typeof viewShape)[];
export const CONFIG_KEYS = Object.keys(configShape) as (keyof typeof configShape)[];

/** Key order inside the sections of `config.json`. */
export const CONFIG_SECTION_KEYS = {
  review: Object.keys(reviewShape),
  checks: Object.keys(checkShape),
  conductor: Object.keys(conductorShape),
  routing: Object.keys(routeShape),
  router: Object.keys(routerShape),
  git: ['auto_commit'],
  notify: Object.keys(notifyShape),
  automations: Object.keys(automationsShape),
  routines: Object.keys(routineShape),
  brain: Object.keys(brainShape),
} as const;

// ---------------------------------------------------------------------------------------
// Reading a schema failure
// ---------------------------------------------------------------------------------------

export interface SchemaIssue {
  /** Where in the value, such as `conductor.max_parallel` or `labels.2`. Empty for the root. */
  path: string;
  message: string;
}

/** Turns a failed parse into plain sentences, one per problem, most specific first. */
export function schemaIssues(error: z.ZodError): SchemaIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

/** `status: must be one of ...; points: must not be negative` */
export function describeIssues(issues: readonly SchemaIssue[], limit = 3): string {
  const shown = issues
    .slice(0, limit)
    .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message));
  const more = issues.length > limit ? ` (and ${issues.length - limit} more)` : '';
  return shown.join('; ') + more;
}

/** What each published schema describes, by its file name in `clara-ipm/schemas`. */
const SCHEMA_TITLES = {
  config: [
    'Clara board config',
    '`.clara/config.json`: the project key, people, workflow and rules.',
  ],
  ticket: [
    'Clara ticket',
    'The front matter of `.clara/tickets/<ID>.md` and `.clara/archive/<ID>.md`.',
  ],
  sprint: ['Clara sprint', 'The front matter of `.clara/sprints/<ID>.md`.'],
  release: ['Clara release', 'The front matter of `.clara/releases/<ID>.md`.'],
  agent: ['Clara agent profile', 'The front matter of `.clara/agents/<name>.md`.'],
  note: [
    'Clara note',
    'The front matter of a playbook, `.clara/playbooks/<name>.md`, or a decision, `.clara/docs/decisions/<name>.md`.',
  ],
  template: ['Clara ticket template', 'The front matter of `.clara/templates/<name>.md`.'],
  view: ['Clara saved view', '`.clara/views/<name>.json`: a named query and how to show it.'],
  event: ['Clara activity event', 'One line of `.clara/activity/<YYYY-MM>.jsonl`.'],
} as const;

/**
 * JSON Schemas for the files in `.clara`, for editors and other tools. Every file Clara
 * writes passes, and every file a schema accepts, Clara reads: names, dates, labels and the
 * rest are the same patterns Clara checks, and lengths count characters as both do. Clara
 * reads a little more than they allow, to forgive hand edits: an optional field left empty,
 * which it reads as unset, and a pull request written as a bare number. A title of 404 is not
 * forgiven; it needs quotes, and Clara says so. They also refuse an offset that might take a
 * time on the first day of year 0 or the last of year 9999 out of range, which takes a sum to
 * tell. What a single file cannot show, such as whether an epic exists, is checked by
 * `clara doctor`. The build publishes them as `clara-ipm/schemas/<name>.schema.json`.
 */
export function jsonSchemas(): Record<keyof typeof SCHEMA_TITLES, Record<string, unknown>> {
  const options = { io: 'input', unrepresentable: 'any' } as const;
  const raw = {
    config: z.toJSONSchema(z.looseObject(configShape), options),
    ticket: z.toJSONSchema(z.looseObject(ticketShape), options),
    sprint: z.toJSONSchema(z.looseObject(sprintShape), options),
    release: z.toJSONSchema(z.looseObject(releaseShape), options),
    agent: z.toJSONSchema(z.looseObject(agentShape), options),
    note: z.toJSONSchema(z.looseObject(noteShape), options),
    template: withoutKeys(z.toJSONSchema(z.looseObject(templateShape), options), TICKET_ONLY_KEYS),
    view: z.toJSONSchema(z.looseObject(viewShape), options),
    event: z.toJSONSchema(eventSchema, options),
  };
  const titled = (name: keyof typeof SCHEMA_TITLES, frontMatter = false) => {
    const { $schema, ...rest } = raw[name] as Record<string, unknown>;
    const [title, description] = SCHEMA_TITLES[name];
    const schema = { $schema, title, description, ...rest };
    return frontMatter ? refusingPrototypeKeys(schema) : schema;
  };
  return {
    config: titled('config'),
    ticket: titled('ticket', true),
    sprint: titled('sprint', true),
    release: titled('release', true),
    agent: titled('agent', true),
    note: titled('note', true),
    template: titled('template', true),
    view: titled('view'),
    event: titled('event'),
  };
}

/** The schema, refusing an object that has any of these keys, as Clara refuses them. */
function withoutKeys(schema: Record<string, unknown>, keys: readonly string[]) {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return {
    ...schema,
    properties: { ...properties, ...Object.fromEntries(keys.map((key) => [key, false])) },
  };
}

/**
 * Front matter that uses a key such as `__proto__`, at any depth, is refused (`format/yaml.ts`).
 * This says so in the schema: every object in it refuses those names, and any value it does
 * not describe, such as a field Clara does not know, is checked the same way all the way down.
 */
function refusingPrototypeKeys(schema: Record<string, unknown>): Record<string, unknown> {
  const names = { not: { enum: [...PROTOTYPE_KEYS] } };
  const anyValue = { $ref: '#/$defs/value' };
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (typeof node !== 'object' || node === null) return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) out[key] = visit(value);
    if (out.type === 'object') {
      out.propertyNames = names;
      const rest = out.additionalProperties;
      const open =
        rest === undefined || (typeof rest === 'object' && Object.keys(rest ?? {}).length === 0);
      if (open) out.additionalProperties = anyValue;
    }
    return out;
  };
  const value = {
    anyOf: [
      { type: 'object', propertyNames: names, additionalProperties: anyValue },
      { type: 'array', items: anyValue },
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
      { type: 'null' },
    ],
  };
  return { ...(visit(schema) as Record<string, unknown>), $defs: { value } };
}
