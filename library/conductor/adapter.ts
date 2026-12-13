/**
 * The seam between Clara and an agent CLI (D8). An adapter knows three things about one
 * agent: whether it is installed, the command that starts or resumes it, and how to read
 * what it prints. Everything else — the worktree, the prompt, the gates, the limits, the
 * board — is the conductor's, and is the same for every agent.
 *
 * An adapter runs nothing itself. `start` and `resume` return a `SpawnSpec`, a plain
 * description of a process, and the conductor starts it. So an adapter can be tested by
 * looking at what it returns, and the one place that starts agents is the conductor.
 */
import type { AgentProfile, PermissionProfile } from '../model/types.js';

/** What B5 asks every place that shows an adapter never run against its real CLI to say. */
export const UNTRIED = 'written from its documentation, and not yet run against the real CLI';

/** What `detect` found on this machine. */
export interface Detection {
  installed: boolean;
  /** As the CLI prints it, such as `2.1.327`. */
  version?: string;
  /** Whether it is signed in, when the CLI can say without a network call. */
  signedIn?: boolean;
}

/** What an agent can do, so the conductor never asks one for more. */
export interface Capabilities {
  /** It can continue a session it started, so a block or a failed check need not start over. */
  resume: boolean;
  /** It prints events as it works, not only at the end. */
  stream: boolean;
  /** It reports tokens and spend. */
  usage: boolean;
  /** It can be given Clara's MCP server for one run. */
  mcp: boolean;
  /** It can ask an MCP tool before doing something its permissions do not allow. */
  approvalBridge: boolean;
  /** It can be made to answer in a JSON shape. */
  structuredOutput: boolean;
  /**
   * Clara can hold it to a permission profile through the agent's own controls. A command of
   * a board's own (`custom`) does what its flags say, so it cannot, and it never reviews.
   */
  permissions: boolean;
}

/** A file the conductor writes before the agent starts and removes after it ends. */
export interface SpawnFile {
  /** Absolute. Always inside the session's scratch folder, never in the worktree. */
  path: string;
  content: string;
}

/** A process to start: what an adapter's `start` and `resume` return. */
export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  /** Added to the conductor's environment. */
  env: Record<string, string>;
  /** Written to the agent's standard input, which is then closed. */
  stdin: string;
  files: SpawnFile[];
}

/** How the agent reaches Clara's tools: the command that serves MCP over stdio. */
export interface McpServerSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Everything an adapter needs to build its command. */
export interface AgentRequest {
  /** The run's id, a ULID. */
  run: string;
  ticket: string;
  /** The worktree the agent works in. */
  cwd: string;
  /**
   * A folder of the session's own, under `CLARA_HOME`, for the files an adapter writes. A
   * resume of the session is given the same folder.
   */
  scratch: string;
  /** The message to the agent: the ticket and what to do, or what changed since. */
  prompt: string;
  /** The working agreement and the rules of the run, for the agent's system prompt. */
  instructions: string;
  /** `null` means the agent's own default. */
  model: string | null;
  /** `read-only` is for reviewers and questions: nothing may change. */
  permissions: PermissionProfile | 'read-only';
  /** Shell commands a guarded run may use without asking: the checks and setup commands. */
  commands: string[];
  /**
   * Whether the agent may ask Clara's `clara_permission` tool about anything its profile does
   * not allow, so a person can approve it from "needs you". Without it, such a call is denied.
   */
  bridge: boolean;
  /**
   * True only when a person on this machine enabled the `open` profile for this repository,
   * an answer kept under `CLARA_HOME` and never read from the repository's config. Adapters
   * refuse to build an `open` run without it.
   */
  openConsent?: boolean;
  limits: { maxTurns: number; maxBudgetUsd: number };
  /**
   * The folders outside the worktree that a commit on the run's branch writes to: the
   * worktree's own git folder, the repository's objects, and the folders of the branch's ref
   * and log; never the other refs, the hooks or the config. An agent whose sandbox keeps
   * writes to the worktree is given these as well, so it can commit.
   */
  commitFolders?: string[];
  /**
   * Commands that only read, which the run's prompt tells the agent to run as they are, such
   * as the reviewer's `git diff <base>...<branch>`. An agent whose rules can only allow a
   * git read with no arguments, or with any, is allowed these exactly.
   */
  reads?: readonly string[];
  /**
   * In a read-only run, the Clara tools that change something which the run is for, by name:
   * `clara_review` for a reviewer, `clara_plan_propose` for a planner. Every other Clara tool
   * it may call only reads. An agent Clara cannot hold to a list of tools is held to
   * read-only by its own controls, and Clara's server refuses what its caller may not do.
   */
  claraWrites?: readonly string[];
  mcp: McpServerSpec;
  /**
   * The session to start, chosen by Clara so the run can be resumed by id even when the
   * agent ends before printing it. Used by agents that accept one.
   */
  session: string;
  /** Added to the agent's environment: `CLARA_ACTOR`, `CLARA_RUN`, `CLARA_TICKET`. */
  env: Record<string, string>;
  /** The profile's command template, for the `custom` adapter, trusted like the checks. */
  command?: string;
}

/**
 * What every agent's output becomes. Readers ignore types they do not know, so more can be
 * added without breaking a run log written today.
 */
export type RunEvent =
  | { type: 'session'; id: string; model?: string }
  | { type: 'text'; text: string }
  /** A tool call, with a short summary a person can read: `Bash: npm test`. */
  | { type: 'tool'; name: string; summary: string }
  | { type: 'permission_request'; tool: string; summary: string }
  | { type: 'permission_denied'; tool: string; summary: string }
  /**
   * Tokens, turns and spend for this call of the agent. Some agents report the spend of the
   * whole session instead, resumes included; `cumulative` says so, and the conductor takes
   * the previous total away to get this call's share.
   */
  | {
      type: 'usage';
      input_tokens: number;
      output_tokens: number;
      turns: number | null;
      cost_usd: number | null;
      cumulative: boolean;
    }
  /** The agent's last word on this call. `stop` says why it stopped when it did not finish. */
  | { type: 'result'; ok: boolean; text: string; stop?: ResultStop }
  | { type: 'error'; message: string };

/** Why an agent stopped short of finishing, when it says. */
export type ResultStop = 'max_turns' | 'max_budget' | 'error';

export const RUN_EVENT_TYPES = [
  'session',
  'text',
  'tool',
  'permission_request',
  'permission_denied',
  'usage',
  'result',
  'error',
] as const;

/** Reads an agent's output one line at a time. Each call of the agent gets a new one. */
export interface LineParser {
  (line: string): RunEvent[];
  /**
   * For an agent that prints no result of its own: its last word, from how it ended. Called
   * once, after the last line, when the agent ended by itself: never when it was stopped or
   * could not start.
   */
  end?(exitCode: number | null, stderr: string): RunEvent[];
}

/** What a parser needs to know about the run it reads. */
export interface ParserContext {
  /** The worktree, so paths in summaries can be shown relative to it. */
  cwd: string;
  /**
   * Hides secrets (see `redact.ts`). A parser masks text before it cuts it short, so a cut
   * cannot split a secret into pieces too small to recognise. The conductor masks every
   * event again before it stores or shows one.
   */
  mask: (text: string) => string;
}

export interface AgentAdapter {
  /** As profiles name it: `claude`, `codex`, `custom`. */
  id: string;
  /** For people: `Claude Code`. */
  title: string;
  /**
   * True for an adapter written from the agent's documentation and never run against the
   * real CLI. Every place that shows the adapter says so (B5).
   */
  experimental: boolean;
  capabilities: Capabilities;
  /**
   * The files of a repository this agent loads by itself that can start programs or let it do
   * more, and that nothing Clara passes it keeps out: relative paths with `/`, a folder for
   * everything under it. A run starts only once a person trusted what they hold (D-112).
   */
  projectFiles?: readonly string[];
  /**
   * The files of a repository the agent loads by itself in a chat a person opens with
   * `clara start`, but that Clara's flags keep out of its headless runs. A chat loads them only
   * once a person trusted what they hold, and starts without them until then (D-180).
   */
  chatFiles?: readonly string[];
  /**
   * Whether the agent is installed here. An adapter whose command lives in its profile
   * (`custom`) is asked with that profile, and is never installed without one.
   */
  detect(
    env: Readonly<Record<string, string | undefined>>,
    profile?: Pick<AgentProfile, 'command'>,
  ): Promise<Detection>;
  /** Why a profile cannot start this agent, such as a custom command that does not parse. */
  problem?(profile: Pick<AgentProfile, 'command'>): string | undefined;
  start(request: AgentRequest): SpawnSpec;
  /** Continues `session` with `request.prompt`. Only called when `capabilities.resume`. */
  resume(request: AgentRequest, session: string): SpawnSpec;
  parser(context: ParserContext): LineParser;
}
