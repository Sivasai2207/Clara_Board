/**
 * Claude Code, the first-class adapter (D8). It runs `claude -p` with streamed JSON output and
 * everything a run needs set by flags, so nothing in the worktree changes how the agent
 * behaves:
 *
 * - `--setting-sources user` leaves out the repository's `.claude/settings.json` and
 *   `settings.local.json`. Their hooks are commands from the repo, and Clara runs nothing
 *   from a repo without trust. The person's own user settings still apply.
 * - `--strict-mcp-config` with a config of Clara's own, so the repo's `.mcp.json` starts
 *   nothing, and the agent gets Clara's tools as itself for this run.
 * - `--settings` with a file of permission rules for the profile. A file rather than
 *   `--allowedTools`, because a check command can hold the spaces and commas that list splits
 *   on. The file also names a hook of Clara's, written for the run, that refuses a shell
 *   command writing a file the rules cannot see, such as `git log --output=<file>`.
 * - The working agreement goes to the system prompt; the prompt itself goes on stdin.
 * - A session id Clara chooses, so the run can be resumed even if the agent dies before
 *   saying which session it was.
 * - Turn and spend limits. Claude Code's spend limit is its own estimate, so the conductor
 *   keeps a limit of its own as well.
 *
 * What the permission rules can stop is up to Claude Code. A rule that the person allowed in
 * their user settings is allowed here too; Clara's refusals are deny rules, which win over
 * any allow.
 */
import { isAbsolute, join } from 'node:path';
import type {
  AgentAdapter,
  AgentRequest,
  LineParser,
  ParserContext,
  RunEvent,
  SpawnSpec,
} from '../adapter.js';
import { type Probe, probe as runProbe } from '../probe.js';
import { oneLine, toolSummary } from '../summary.js';
import { refusalHook } from './common.js';

/**
 * What Claude Code loads from a repository by itself that can start programs: the project's
 * settings, whose hooks, status line and helpers are commands, and its MCP servers. A headless
 * run leaves all of them out with `--setting-sources user` and `--strict-mcp-config`; a chat
 * loads them only once a person trusted them (D-180).
 */
export const CHAT_FILES: readonly string[] = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.mcp.json',
];

export interface ClaudeAdapterOptions {
  /** The command to run. Default `claude`. Tests point it at the fake agent. */
  command?: string;
  /** Arguments put before Clara's own, such as a script for `node`. */
  args?: readonly string[];
  probe?: Probe;
}

/** The name Clara's MCP server has inside the agent, which its tool names start with. */
export const CLARA_SERVER = 'clara';

/** The tool Claude Code asks before anything the rules do not allow, when the bridge is on. */
export const PERMISSION_TOOL = `mcp__${CLARA_SERVER}__clara_permission`;

/** Claude Code's permission mode for each profile. */
export const CLAUDE_MODES = {
  // Edits inside the worktree are accepted; anything else needs a rule or the bridge.
  guarded: 'acceptEdits',
  // Claude Code's own safety classifier decides.
  auto: 'auto',
  // Nothing is asked. The conductor refuses this profile unless the project enabled it.
  open: 'bypassPermissions',
  // Anything without a rule is refused, and nothing is asked.
  'read-only': 'dontAsk',
} as const;

/** Git commands that only read. */
const GIT_READS = ['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse', 'blame'].flatMap(
  (command) => [`Bash(git ${command})`, `Bash(git ${command} *)`],
);

/** The tools that only read files. They need no rule in most modes; `dontAsk` wants one. */
const FILE_READS = ['Read', 'Glob', 'Grep'];

/**
 * Clara's tools a read-only run may use: the ones that only read. The request adds the one it
 * is for (`claraWrites`): `clara_review` for a reviewer, `clara_plan_propose` for a planner.
 */
export const READ_ONLY_CLARA_TOOLS = [
  'clara_project',
  'clara_next',
  'clara_list',
  'clara_get',
  'clara_context',
  'clara_sprint',
  'clara_standup',
] as const;

/**
 * Refused in every profile: pushing, and the git commands that throw work away or rewrite
 * it. Opening or merging a pull request is the conductor's job, after review.
 */
export const ALWAYS_DENIED = [
  'Bash(git push)',
  'Bash(git push *)',
  'Bash(git reset --hard)',
  'Bash(git reset --hard *)',
  'Bash(git clean *)',
  'Bash(git checkout -f *)',
  'Bash(git checkout --force *)',
  'Bash(git branch -D *)',
  'Bash(git branch --delete --force *)',
  'Bash(git rebase)',
  'Bash(git rebase *)',
  'Bash(git worktree *)',
  'Bash(git filter-branch *)',
  'Bash(git update-ref *)',
  // Writes what a read prints to any file; the run's hook refuses it however it is quoted.
  'Bash(git *--output*)',
  'Bash(gh pr create *)',
  'Bash(gh pr merge *)',
];

/**
 * Refused in a read-only run as well. Claude Code also loads the person's own settings, and a
 * refusal wins over an allow from anywhere, so a reviewer cannot edit even where the person
 * allows themselves to without asking.
 */
export const READ_ONLY_DENIED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

/**
 * Rules allowing one declared command, and each command in it when it chains several, since
 * Claude Code checks each part of `a && b` on its own. A part a rule cannot state exactly is
 * left out: `*` is a wildcard in a rule, and brackets end one early. The agent then asks the
 * bridge for it, or is refused.
 */
export function commandRules(command: string): string[] {
  const exact = (part: string) => !/[*()\n`]|\$\(/.test(part);
  const whole = command.trim();
  const parts = whole.split(/&&|\|\||;|\|/).map((part) => part.trim());
  const rules = [whole, ...parts].filter((part) => part !== '' && exact(part));
  return [...new Set(rules)].map((part) => `Bash(${part})`);
}

/** The permission rules for a request, as Claude Code's settings expect them. */
export function permissionRules(request: AgentRequest): { allow: string[]; deny: string[] } {
  const ourTools = `mcp__${CLARA_SERVER}`;
  let allow: string[];
  switch (request.permissions) {
    case 'guarded':
      allow = [
        ...FILE_READS,
        ...request.commands.flatMap(commandRules),
        ...GIT_READS,
        'Bash(git add *)',
        'Bash(git commit *)',
        ourTools,
      ];
      break;
    case 'read-only':
      allow = [
        ...FILE_READS,
        ...GIT_READS,
        ...[...READ_ONLY_CLARA_TOOLS, ...(request.claraWrites ?? [])].map(
          (tool) => `${ourTools}__${tool}`,
        ),
      ];
      break;
    default:
      allow = [ourTools];
  }
  const deny =
    request.permissions === 'read-only' ? [...ALWAYS_DENIED, ...READ_ONLY_DENIED] : ALWAYS_DENIED;
  return { allow: [...new Set(allow)], deny: [...deny] };
}

/**
 * The settings of a run: its permission rules, and a hook that refuses, before the rules are
 * asked, a shell command that writes a file they cannot see (`refusedCommand`). An open run,
 * which may write anything, has no hook.
 */
export function runSettings(request: AgentRequest, hook: string) {
  const permissions = permissionRules(request);
  if (request.permissions === 'open') return { permissions };
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(hook)}`;
  return {
    permissions,
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] },
  };
}

/** A dollar amount as the flag takes it: never zero, which Claude Code would refuse. */
const usd = (amount: number): string => String(Math.max(0.01, Math.round(amount * 100) / 100));

function spawnSpec(
  options: Required<Pick<ClaudeAdapterOptions, 'command' | 'args'>>,
  request: AgentRequest,
  session: { start: string } | { resume: string },
): SpawnSpec {
  if (request.permissions === 'open' && request.openConsent !== true) {
    // A second lock behind the conductor's: nothing builds a run that skips every prompt
    // unless a person on this machine said yes to it for this repository.
    throw new Error('An open run needs this machine’s consent for the repository.');
  }
  const paths = {
    mcp: join(request.scratch, 'mcp.json'),
    settings: join(request.scratch, 'settings.json'),
    instructions: join(request.scratch, 'instructions.md'),
    hook: join(request.scratch, 'refuse.mjs'),
  };
  const args = [
    ...options.args,
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    CLAUDE_MODES[request.permissions],
    '--setting-sources',
    'user',
    '--settings',
    paths.settings,
    '--strict-mcp-config',
    '--mcp-config',
    paths.mcp,
    '--append-system-prompt-file',
    paths.instructions,
    '--max-turns',
    String(request.limits.maxTurns),
    '--max-budget-usd',
    usd(request.limits.maxBudgetUsd),
  ];
  if (request.model !== null) args.push('--model', request.model);
  if (request.bridge && request.permissions !== 'read-only') {
    args.push('--permission-prompt-tool', PERMISSION_TOOL);
  }
  if ('start' in session) args.push('--session-id', session.start);
  else args.push('--resume', session.resume);

  const mcp = {
    mcpServers: {
      [CLARA_SERVER]: {
        type: 'stdio',
        command: request.mcp.command,
        args: request.mcp.args,
        env: request.mcp.env,
      },
    },
  };
  return {
    command: options.command,
    args,
    cwd: request.cwd,
    env: { ...request.env },
    stdin: request.prompt,
    files: [
      { path: paths.mcp, content: `${JSON.stringify(mcp, null, 2)}\n` },
      {
        path: paths.settings,
        content: `${JSON.stringify(runSettings(request, paths.hook), null, 2)}\n`,
      },
      { path: paths.hook, content: refusalHook() },
      { path: paths.instructions, content: request.instructions },
    ],
  };
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const number = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/** Why a run stopped short, from the subtype of Claude Code's result. */
const STOPS: Record<string, 'max_turns' | 'max_budget' | 'error'> = {
  error_max_turns: 'max_turns',
  error_max_budget_usd: 'max_budget',
  error_during_execution: 'error',
};

/**
 * Reads `--output-format stream-json`: a `system` `init` line first, then the assistant's
 * messages and the tool results, then one `result` line. Lines of any other type, and lines
 * that are not JSON, say nothing a run needs; the raw log keeps them.
 */
export function claudeParser(context: ParserContext): LineParser {
  /** The tool calls seen, by id, so a denial can say what was denied. */
  const calls = new Map<string, { name: string; summary: string }>();
  const denied = new Set<string>();
  // Paths are shown relative to the folder as the agent names it in its first line: its real
  // path, which differs from the one Clara was given when a link leads there (on macOS the
  // temporary folder, /var, is a link to /private/var).
  let seen = context;

  const init = (message: Json): RunEvent[] => {
    const events: RunEvent[] = [];
    if (typeof message.cwd === 'string' && isAbsolute(message.cwd)) {
      seen = { ...context, cwd: message.cwd };
    }
    if (typeof message.session_id === 'string' && message.session_id !== '') {
      events.push({
        type: 'session',
        id: message.session_id,
        ...(typeof message.model === 'string' && { model: message.model }),
      });
    }
    const servers = Array.isArray(message.mcp_servers) ? message.mcp_servers : [];
    const ours = servers.find((server) => isObject(server) && server.name === CLARA_SERVER);
    if (isObject(ours) && ours.status !== 'connected') {
      events.push({
        type: 'error',
        message: `Clara's tools did not start inside the agent (status: ${oneLine(String(ours.status), 40)}), so it cannot update the board.`,
      });
    }
    return events;
  };

  const assistant = (message: Json): RunEvent[] => {
    const content = isObject(message.message) ? message.message.content : undefined;
    if (!Array.isArray(content)) return [];
    // A subagent's words are its own business; its tool calls are still the run's.
    const main = message.parent_tool_use_id === null || message.parent_tool_use_id === undefined;
    const events: RunEvent[] = [];
    for (const block of content) {
      if (!isObject(block)) continue;
      if (block.type === 'text' && main && typeof block.text === 'string') {
        const text = block.text.trim();
        if (text !== '') events.push({ type: 'text', text });
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        const summary = toolSummary(block.name, block.input, seen);
        if (typeof block.id === 'string') calls.set(block.id, { name: block.name, summary });
        events.push({ type: 'tool', name: block.name, summary });
      }
    }
    return events;
  };

  const result = (message: Json): RunEvent[] => {
    const events: RunEvent[] = [];
    const denials = Array.isArray(message.permission_denials) ? message.permission_denials : [];
    for (const denial of denials) {
      if (!isObject(denial) || typeof denial.tool_name !== 'string') continue;
      const id = typeof denial.tool_use_id === 'string' ? denial.tool_use_id : undefined;
      if (id !== undefined && denied.has(id)) continue;
      if (id !== undefined) denied.add(id);
      events.push({
        type: 'permission_denied',
        tool: denial.tool_name,
        summary:
          (id === undefined ? undefined : calls.get(id)?.summary) ??
          toolSummary(denial.tool_name, denial.tool_input, seen),
      });
    }
    const usage = isObject(message.usage) ? message.usage : {};
    events.push({
      type: 'usage',
      input_tokens:
        number(usage.input_tokens) +
        number(usage.cache_creation_input_tokens) +
        number(usage.cache_read_input_tokens),
      output_tokens: number(usage.output_tokens),
      turns: typeof message.num_turns === 'number' ? number(message.num_turns) : null,
      cost_usd: typeof message.total_cost_usd === 'number' ? number(message.total_cost_usd) : null,
      // On a resumed session, Claude Code's total is the session's, not this call's.
      cumulative: true,
    });
    const subtype = typeof message.subtype === 'string' ? message.subtype : '';
    const ok = subtype === 'success' && message.is_error !== true;
    const stop = ok ? undefined : (STOPS[subtype] ?? 'error');
    events.push({
      type: 'result',
      ok,
      text: typeof message.result === 'string' ? message.result : '',
      ...(stop !== undefined && { stop }),
    });
    return events;
  };

  return (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return [];
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return [];
    }
    if (!isObject(message)) return [];
    if (message.type === 'system' && message.subtype === 'init') return init(message);
    if (message.type === 'assistant') return assistant(message);
    if (message.type === 'result') return result(message);
    return [];
  };
}

/** The Claude Code adapter. */
export function claudeAdapter(options: ClaudeAdapterOptions = {}): AgentAdapter {
  const command = options.command ?? 'claude';
  const prefix = [...(options.args ?? [])];
  const probe = options.probe ?? runProbe;
  return {
    id: 'claude',
    title: 'Claude Code',
    chatFiles: CHAT_FILES,
    // A real run of Claude Code 2.1.332 went through it end to end on 2026-11-28 (docs/VERIFIED.md).
    experimental: false,
    capabilities: {
      resume: true,
      stream: true,
      usage: true,
      mcp: true,
      approvalBridge: true,
      structuredOutput: true,
      permissions: true,
    },
    async detect(env) {
      const version = await probe(command, [...prefix, '--version'], env);
      if (version === undefined || version.code !== 0) return { installed: false };
      const number = /\d+\.\d+\.\d+[\w.+-]*/.exec(version.stdout)?.[0];
      // Only `loggedIn` is read. The rest names the account, which Clara never keeps.
      const auth = await probe(command, [...prefix, 'auth', 'status', '--json'], env);
      let signedIn: boolean | undefined;
      try {
        const status: unknown = JSON.parse(auth?.stdout ?? '');
        if (isObject(status) && typeof status.loggedIn === 'boolean') signedIn = status.loggedIn;
      } catch {
        // An older Claude Code without `auth status`: whether it is signed in is unknown.
      }
      return {
        installed: true,
        ...(number !== undefined && { version: number }),
        ...(signedIn !== undefined && { signedIn }),
      };
    },
    start: (request) => spawnSpec({ command, args: prefix }, request, { start: request.session }),
    resume: (request, session) =>
      spawnSpec({ command, args: prefix }, request, { resume: session }),
    parser: claudeParser,
  };
}
