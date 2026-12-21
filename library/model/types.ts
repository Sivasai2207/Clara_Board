/**
 * The shapes Clara reads and writes. These interfaces are the public contract: they are
 * written by hand and import nothing, so the published type declarations never depend on a
 * third-party package (DECISIONS D-018). The schemas in `schemas.ts` are checked at compile
 * time to describe exactly these shapes.
 */

export const STATUSES = ['backlog', 'todo', 'in_progress', 'blocked', 'in_review', 'done'] as const;
export type Status = (typeof STATUSES)[number];

export const TICKET_TYPES = ['epic', 'story', 'task', 'bug', 'chore', 'spike'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

/** `p0` is the most urgent. */
export const PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** How hard Claude Code thinks, as its `--effort` flag takes it (D-158). */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** The short model names Claude Code's `--model` flag takes. A full `claude-…` id works too. */
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus', 'fable'] as const;

/**
 * The coding agents `clara start` opens a chat with at a terminal (D-169). Claude Code is the
 * one Clara knows best: its chats are carried on, report when they wait, and have the refused
 * git commands enforced. The others are told the same rules and reach the board through
 * Clara's MCP server where they take one for a session, else through the `clara` command.
 */
export const CHAT_AGENTS = [
  'claude',
  'codex',
  'gemini',
  'cursor',
  'copilot',
  'antigravity',
] as const;
export type ChatAgent = (typeof CHAT_AGENTS)[number];

/** Each chat agent as people know it. */
export const CHAT_AGENT_NAMES: Record<ChatAgent, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  cursor: 'Cursor',
  copilot: 'Copilot',
  antigravity: 'Antigravity',
};

/**
 * The efforts each chat agent takes, in Clara's words, as its own documentation gives them:
 * Codex's `model_reasoning_effort` stops at xhigh, and Gemini CLI, Cursor and Antigravity take
 * none from Clara.
 */
export const CHAT_EFFORTS: Record<ChatAgent, readonly Effort[]> = {
  claude: EFFORTS,
  codex: ['low', 'medium', 'high', 'xhigh'],
  gemini: [],
  cursor: [],
  copilot: EFFORTS,
  antigravity: [],
};

export const SPRINT_STATUSES = ['planned', 'active', 'closed'] as const;
export type SprintStatus = (typeof SPRINT_STATUSES)[number];

export const RELEASE_STATUSES = ['planned', 'released'] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

/** The notes agents learn from (D10): how-to playbooks and the decisions a project made. */
export const NOTE_KINDS = ['playbook', 'decision'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** A draft waits for a person; only an accepted note reaches an agent's context pack. */
export const NOTE_STATUSES = ['draft', 'accepted'] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export const REVIEW_MODES = ['human', 'agent', 'gates'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export const PERMISSION_PROFILES = ['guarded', 'auto', 'open'] as const;
export type PermissionProfile = (typeof PERMISSION_PROFILES)[number];

export const RUNTIMES = ['local', 'actions'] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const ON_APPROVE = ['pr', 'merge', 'none'] as const;
export type OnApprove = (typeof ON_APPROVE)[number];

/** Whether approved work lands ticket by ticket, or an epic's tickets gather on its branch first (D-179). */
export const LAND_PER = ['ticket', 'epic'] as const;
export type LandPer = (typeof LAND_PER)[number];

export const NOTIFY_FORMATS = ['json', 'slack', 'discord', 'telegram'] as const;
export type NotifyFormat = (typeof NOTIFY_FORMATS)[number];

/** Front matter keys Clara does not know. They are kept and written back untouched. */
export type Extra = Record<string, unknown>;

export interface TicketLinks {
  relates: string[];
  duplicates: string[];
}

/**
 * One ticket: the front matter of `tickets/GEN-12.md` plus its Markdown body.
 * Lists are always present (possibly empty); optional scalars are absent when unset.
 */
export interface Ticket {
  id: string;
  title: string;
  type: TicketType;
  status: Status;
  priority: Priority;
  points?: number;
  estimate_minutes?: number;
  /** A person's name, or `agent:<name>`. */
  assignee?: string;
  labels: string[];
  epic?: string;
  parent?: string;
  sprint?: string;
  release?: string;
  depends_on: string[];
  links: TicketLinks;
  /** `YYYY-MM-DD`. */
  due?: string;
  /** The ticket's place in the board's one order. Sorts as a plain string; see `rules/rank.ts`. */
  rank: string;
  branch?: string;
  pr?: string;
  /** The Claude model a chat on this ticket starts with: an alias or a `claude-…` id (D-158). */
  model?: string;
  /** How hard that chat thinks (D-158). */
  effort?: Effort;
  /** The repositories its work is in, by name or https address; none when unset (D-165). */
  repos?: string[];
  blocked_reason?: string;
  blocked_question?: string;
  created: string;
  updated: string;
  started?: string;
  completed?: string;
  /** When an agent first rewrote the ticket; the person's words are kept in `## Original` (D-160). */
  refined?: string;
  /** Where the ticket came from: `routine:<name>/<date>` or `<source>:<id>` (see `originSchema`). */
  origin?: string;
  /** Markdown after the front matter, including the criteria and handoff sections. */
  body: string;
  extra?: Extra;
}

export interface SprintCommitment {
  tickets: string[];
  points: number;
}

export interface SprintResult {
  done: string[];
  points: number;
  returned: string[];
}

export interface Sprint {
  /** `S3`. */
  id: string;
  name: string;
  goal?: string;
  status: SprintStatus;
  /** Planned window, `YYYY-MM-DD`. */
  start?: string;
  end?: string;
  /** When the sprint was actually started and closed. */
  started?: string;
  closed?: string;
  /** What was in the sprint the moment it started. */
  commitment?: SprintCommitment;
  /** What was done and what went back to the backlog when it closed. */
  result?: SprintResult;
  created: string;
  /** Notes, and the report written on close. */
  body: string;
  extra?: Extra;
}

export interface Release {
  /** The file name without extension, such as `v0.2.0`. */
  id: string;
  name?: string;
  status: ReleaseStatus;
  /** Target date, `YYYY-MM-DD`. */
  date?: string;
  released?: string;
  created: string;
  /** Notes, and the changelog written when the release ships. */
  body: string;
  extra?: Extra;
}

/**
 * A playbook (`playbooks/<name>.md`) or a decision (`docs/decisions/<name>.md`). A file a
 * person wrote with no front matter reads as accepted, titled by its first heading.
 */
export interface Note {
  kind: NoteKind;
  /** The file name without extension, such as `send-email`. */
  name: string;
  title: string;
  status: NoteStatus;
  labels: string[];
  /** Tickets and epics the note is about. */
  tickets: string[];
  /** Paths in the repository it is about: a file, a folder ending in `/`, or a pattern with `*`. */
  files: string[];
  proposed_by?: string;
  created?: string;
  accepted?: string;
  accepted_by?: string;
  body: string;
  extra?: Extra;
}

/**
 * A ticket template: `templates/<name>.md`. What a new ticket made from it starts with: some of
 * a ticket's fields and a body, which may hold acceptance criteria as a ticket's does. Fields
 * that belong to one ticket only, such as its id, status and dates, are not part of it.
 */
export interface TicketTemplate {
  /** The file name without extension, such as `bug`. */
  name: string;
  type?: TicketType;
  priority?: Priority;
  points?: number;
  labels: string[];
  epic?: string;
  release?: string;
  body: string;
  extra?: Extra;
}

export interface AgentProfile {
  name: string;
  adapter: string;
  /** `null` means the adapter's default model. */
  model: string | null;
  runtime: Runtime;
  max_parallel: number;
  permissions: PermissionProfile;
  /**
   * For the `custom` adapter: the command that starts the agent, such as
   * `aider --yes --message {prompt}`. Trusted like the board's checks before it runs.
   */
  command?: string;
  /** Extra instructions appended to every prompt for this agent. */
  body: string;
  extra?: Extra;
}

export interface Check {
  name: string;
  run: string;
  timeout_s: number;
}

export interface Route {
  /** A query (see `docs/QUERY.md`). The first matching route wins; a route without one always matches. */
  when?: string;
  agent: string;
  model?: string;
}

export interface NotifyTarget {
  on: string[];
  /** A URL, or `env:NAME` to read it from the environment so no secret is committed. */
  webhook: string;
  format: NotifyFormat;
}

export interface Routine {
  name: string;
  /** `daily`, `weekly:mon`, `monthly:1` and so on. */
  every: string;
  title: string;
  type?: TicketType;
  priority?: Priority;
  labels?: string[];
  body?: string;
  assignee?: string;
}

export interface ReviewConfig {
  mode: ReviewMode;
  /** The agent that gives the second opinion, by profile name. `null` when there is none. */
  reviewer: string | null;
  /**
   * Whether a pull request merged on GitHub approves its ticket in review (D-162). Absent means
   * yes, so a config written before it existed stays byte for byte as it was.
   */
  merged_pr_approves?: boolean;
}

export interface ConductorConfig {
  max_parallel: number;
  max_minutes: number;
  max_attempts: number;
  /** The most turns one run may take, over all its attempts. */
  max_turns: number;
  /** The most one run may spend, over all its attempts. */
  max_budget_usd: number;
  daily_budget_usd: number;
  base_branch: string;
  setup: string[];
  on_approve: OnApprove;
  /**
   * `epic` gathers an epic's tickets on its own branch, `clara/epic/<id>`, and lands the epic
   * as one (D-179). Left out, as `ticket`, so a config written before it stays as it was.
   */
  land_per?: LandPer;
}

/** A command from the repository that chooses the agent for a ticket (D-103). */
export interface RouterConfig {
  command: string | null;
}

export interface Automations {
  epic_auto_done: boolean;
  flag_stale: boolean;
  sprint_digest: boolean;
}

/** `.clara/config.json`. */
export interface Config {
  /** The format version of the whole folder. */
  version: number;
  /** The ticket prefix, such as `GEN`. */
  key: string;
  name: string;
  people: string[];
  review: ReviewConfig;
  checks: Check[];
  conductor: ConductorConfig;
  routing: Route[];
  router: RouterConfig;
  wip_limits: Partial<Record<Status, number>>;
  stale_after_minutes: number;
  git: { auto_commit: boolean };
  notify: NotifyTarget[];
  automations: Automations;
  routines: Routine[];
  /** What the brain reads besides the board (D-170). Absent means the defaults. */
  brain?: BrainConfig;
  extra?: Extra;
}

/** `config.brain`. */
export interface BrainConfig {
  /**
   * The repository's own documents the brain reads, as patterns from the top of the repository.
   * Absent means `README.md`, `CHANGELOG.md` and `docs/**\/*.md`; an empty list reads none.
   */
  sources?: string[];
  /**
   * Whether handing work in writes its conversation note in `conversations/` (D-171). Absent
   * means it does.
   */
  remember?: boolean;
  /**
   * Whether the board is kept on this machine: the repository's `.gitignore` names its folder,
   * so git leaves it out and Sync only pulls. Absent means it is committed with the code.
   */
  private?: boolean;
}

/** A saved filter: `.clara/views/<name>.json`. */
export interface View {
  name: string;
  query: string;
  layout: 'board' | 'list';
  group_by?: 'epic' | 'assignee' | 'priority';
  extra?: Extra;
}

/** Every kind of event Clara writes today. Readers must tolerate kinds they do not know. */
export const EVENT_KINDS = [
  'board_created',
  'created',
  'updated',
  'moved',
  'assigned',
  'claimed',
  'released',
  'blocked',
  'answered',
  'commented',
  'attached',
  'checkpointed',
  'completed',
  'verified',
  'reviewed',
  'approved',
  'changes_requested',
  'rejected',
  'linked',
  'unlinked',
  'ranked',
  'archived',
  'restored',
  'sprint_created',
  'sprint_updated',
  'sprint_started',
  'sprint_closed',
  'release_created',
  'release_shipped',
  'config_changed',
  'agent_saved',
  'view_saved',
  'view_deleted',
  'doc_saved',
  'doc_deleted',
  'knowledge_proposed',
  'knowledge_accepted',
  'knowledge_rejected',
  'plan_applied',
  'imported',
  'renumbered',
  'repaired',
  'migrated',
  'synced',
  'run_started',
  'run_finished',
  'undone',
  'refined',
  'chat_started',
  'chat_ended',
  'worklog_added',
  'worklog_edited',
  'worklog_deleted',
  'timer_started',
  'timer_stopped',
  'timer_discarded',
  'timer_resumed',
  'time_settings_changed',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** One line of `activity/YYYY-MM.jsonl`. */
export interface Event {
  v: 1;
  /** A ULID: sorts by time, unique across machines. */
  id: string;
  ts: string;
  /** A person's name, `agent:<name>`, or `system`. */
  actor: string;
  kind: EventKind | (string & {});
  ticket?: string;
  data?: Record<string, unknown>;
}

export type ActorKind = 'person' | 'agent' | 'system';

export interface Actor {
  kind: ActorKind;
  /** For an agent this is the profile name without the `agent:` prefix. */
  name: string;
}

/** One acceptance criterion from the ticket body. */
export interface Criterion {
  text: string;
  done: boolean;
}

/** A file in the board that could not be understood. `clara doctor` reports these. */
export interface FileProblem {
  path: string;
  message: string;
  hint: string;
}
