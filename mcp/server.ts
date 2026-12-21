/**
 * The MCP server (D5): the tools in `tools.ts`, the resources in `resources.ts` and the
 * prompts in `prompts.ts`, with the working agreement as its instructions. It knows nothing of how it is reached, so the same server answers over stdio
 * (`clara mcp`) and over HTTP (the hosted app).
 *
 * Everything that arrives here is an agent (D-074). The agent is named, in order, by
 * `CLARA_ACTOR` when the server was started with an agent in it, by an `actor` argument, or by
 * the name the client gave when it connected. Whatever the name, it acts as `agent:<name>`:
 * nothing said over MCP can act as a person.
 */
import {
  type CallToolResult,
  CLIENT_INFO_META_KEY,
  McpServer,
  type ServerContext,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import { agreementMarkdown } from '../library/context/agreement.js';
import { visible } from '../library/context/fence.js';
import { fail, isClaraError, toClaraError } from '../library/errors.js';
import { isAgentName } from '../library/model/ids.js';
import { execute, type Session } from '../library/ops/engine.js';
import type { JsonSchemaObject } from '../library/ops/schema.js';
import { VERSION } from '../library/version.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import {
  type Call,
  forAgents,
  RUN_TOOLS,
  readsOnly,
  TOOLS,
  type ToolSpec,
  toolInput,
} from './tools.js';

export interface ClaraServerOptions {
  readOnly?: boolean;
  /** Organization bearer credentials offer only their explicit, reviewed tool subset. */
  restricted?: {
    tools: readonly ToolSpec[];
    authorizeOperation(name: string, input: Record<string, unknown>): void;
  };
  /** The board, for one tool call. It throws NO_BOARD while there is none. */
  session(): Session;
  /** `CLARA_ACTOR` as the server was started. It names the agent when it names an agent. */
  actor?: string | undefined;
  /** Told of an error that is not one of Clara's refusals: a bug. */
  onBug?(error: unknown): void;
  /**
   * `CLARA_RUN`: the run that started this server, when a run did. Then the server offers the
   * tools of RUN_TOOLS too, each acting for this run only.
   */
  run?: string | undefined;
  /**
   * `CLARA_PLAN_RUN`: the plan run that started this server (D-120). Then the server offers
   * only the tools that read, and `clara_plan_propose`: a planner proposes, and changes
   * nothing on the board, whatever its agent's own controls allow.
   */
  planRun?: string | undefined;
  /**
   * `CLARA_PLAN_PURPOSE`: what that plan run is for. A run that answers a question (`ask`)
   * proposes nothing either, so its server offers only the tools that read.
   */
  planPurpose?: string | undefined;
  /** Told after each tool call, so the chat's record shows what it last did (D-158). */
  onCall?(tool: string, actor: string, session: Session): Promise<void>;
}

/** The tools a plan run's server offers. */
export const PLAN_RUN_TOOLS: readonly string[] = TOOLS.filter(
  (tool) => readsOnly(tool) || tool.name === 'clara_plan_propose',
).map((tool) => tool.name);

/** The tools the server of a plan run that answers a question offers: only those that read. */
export const ASK_RUN_TOOLS: readonly string[] = TOOLS.filter(readsOnly).map((tool) => tool.name);

/** What the server tells every agent when it connects. */
export const INSTRUCTIONS = [
  'Clara is the project board for this repository: tickets, sprints and reviews, kept as Markdown in `.clara/` and shared through git. You may run it for the person you work with: set it up, write the plan, make and order the tickets and work them. The one thing that stays theirs is approving what is done. You work on it as an agent.',
  '',
  'The working agreement:',
  '',
  agreementMarkdown(),
].join('\n');

/** The field every tool adds for the agent's name (D-074). */
export const ACTOR_FIELD =
  'Your name as an agent: "claude" or "agent:claude". Usually left out: Clara takes it from CLARA_ACTOR or from your client, and then refuses any other name. It always means an agent, never a person, and a connection keeps the name its first call used.';

/** Names a client gives itself, read as the agent behind it: `claude-code` is claude. */
const KNOWN_AGENTS = [
  'antigravity',
  'claude',
  'cline',
  'codex',
  'copilot',
  'cursor',
  'gemini',
  'goose',
  'opencode',
  'windsurf',
];

/** The agent named by `name` or `agent:name`, or undefined when it is not a valid name. */
function agentIn(text: string): string | undefined {
  const name = text.startsWith('agent:') ? text.slice('agent:'.length) : text;
  return isAgentName(name) ? name : undefined;
}

/** The agent behind a client's name: `claude-code` is claude, `My Tool 2` is my-tool-2. */
export function agentForClient(client: string): string | undefined {
  const slug = client
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 40)
    .replace(/[^a-z0-9]+$/, '');
  const known = slug.split(/[._-]/).find((word) => KNOWN_AGENTS.includes(word));
  const name = known ?? slug;
  return isAgentName(name) ? name : undefined;
}

/**
 * Who a call acts as, always `agent:<name>`. `fixed` is `CLARA_ACTOR`, which counts only when
 * it names an agent; `asked` is the call's `actor` argument; `client` is the client's name;
 * `pinned` is who earlier calls on this connection acted as.
 *
 * The `actor` argument is written by the model, so it cannot outrank anything set outside
 * the model: a server started for one agent, or a client that names a known agent, keeps that
 * name, and a connection keeps the name its first call acted as. Otherwise an agent could
 * approve its own work under another agent's name.
 */
export function resolveAgent(sources: {
  fixed?: string | undefined;
  asked?: unknown;
  client?: string | undefined;
  pinned?: string | undefined;
}): string {
  let asked: string | undefined;
  if (sources.asked !== undefined && sources.asked !== '') {
    asked = typeof sources.asked === 'string' ? agentIn(sources.asked.trim()) : undefined;
    if (asked === undefined) {
      throw fail(
        'INVALID_INPUT',
        `${JSON.stringify(sources.asked)} is not a valid agent name.`,
        'Use lower-case letters, digits, dots, dashes and underscores, such as "claude", or leave actor out.',
      );
    }
  }
  const fixed = sources.fixed?.startsWith('agent:') ? agentIn(sources.fixed) : undefined;
  if (fixed !== undefined) {
    if (asked !== undefined && asked !== fixed) {
      throw fail(
        'INVALID_INPUT',
        `This server acts for agent:${fixed}, so it cannot act as agent:${asked}.`,
        'Leave actor out. Another agent needs its own server, started with its own CLARA_ACTOR.',
      );
    }
    return `agent:${fixed}`;
  }
  const client = sources.client === undefined ? undefined : agentForClient(sources.client);
  if (client !== undefined && KNOWN_AGENTS.includes(client)) {
    if (asked !== undefined && asked !== client) {
      throw fail(
        'INVALID_INPUT',
        `This client is ${client}, so its calls act as agent:${client}, not agent:${asked}.`,
        'Leave actor out. To act as another agent, start a server with CLARA_ACTOR=agent:<name>.',
      );
    }
    return `agent:${client}`;
  }
  const pinned = sources.pinned === undefined ? undefined : agentIn(sources.pinned);
  if (pinned !== undefined) {
    if (asked !== undefined && asked !== pinned) {
      throw fail(
        'INVALID_INPUT',
        `This connection acts as agent:${pinned}, so it cannot act as agent:${asked}.`,
        'Leave actor out. Another agent needs its own connection.',
      );
    }
    return `agent:${pinned}`;
  }
  return `agent:${asked ?? client ?? 'mcp'}`;
}

/** The name the client gave: in this request under the current protocol, or when it connected. */
function clientName(server: McpServer, context: ServerContext): string | undefined {
  for (const meta of [context.mcpReq._meta, context.mcpReq.envelope]) {
    const info = (meta as Record<string, unknown> | undefined)?.[CLIENT_INFO_META_KEY];
    if (typeof info === 'object' && info !== null) {
      const name = (info as Record<string, unknown>).name;
      if (typeof name === 'string') return name;
    }
  }
  return server.server.getClientVersion()?.name;
}

type Args = Record<string, unknown>;

/** A tool's input as a client sees it: what the tool takes, and the agent's name. */
export function advertisedInput(tool: ToolSpec): JsonSchemaObject {
  const base = toolInput(tool);
  return {
    ...base,
    properties: { ...base.properties, actor: { type: 'string', description: ACTOR_FIELD } },
  };
}

/**
 * A tool's input as the SDK wants it: JSON Schema to list, and a check that only asks for an
 * object. The operation checks the fields itself, with the error and hint every door gives.
 */
function inputSchema(tool: ToolSpec, restricted = false): StandardSchemaWithJSON<Args, Args> {
  const json = restricted ? toolInput(tool) : advertisedInput(tool);
  return {
    '~standard': {
      version: 1,
      vendor: 'clara',
      validate(value) {
        if (value === undefined || value === null) return { value: {} };
        if (typeof value !== 'object' || Array.isArray(value)) {
          return { issues: [{ message: 'The arguments must be an object.' }] };
        }
        return { value: value as Args };
      },
      jsonSchema: { input: () => json, output: () => json },
    },
  };
}

function text(content: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: content }], ...(isError ? { isError } : {}) };
}

/** A refusal as an agent reads it: the code, what happened, what to do. */
function refusalText(error: unknown): string {
  const refused = toClaraError(error);
  const lines = [`${refused.code}: ${forAgents(refused.message)}`];
  if (refused.hint !== '') lines.push(forAgents(refused.hint));
  return visible(lines.join('\n'));
}

/**
 * A refusal as a tool error an agent can act on. A run's tool answers its agent's CLI, which
 * reads only JSON, so there a refusal is a denial with the same words (D-107).
 */
function refusal(tool: ToolSpec, error: unknown): CallToolResult {
  if (tool.inRun === true) {
    return text(JSON.stringify({ behavior: 'deny', message: refusalText(error) }));
  }
  return text(refusalText(error), true);
}

/** A new server for one connection. */
export function createServer(options: ClaraServerOptions): McpServer {
  const server = new McpServer(
    { name: 'clara', title: 'Clara', version: VERSION },
    {
      instructions: options.restricted
        ? 'This credential is limited to the project and tools shown. Never impersonate a person or operate outside this project.'
        : INSTRUCTIONS,
    },
  );
  /** Who this connection's first call acted as; every later call acts as the same agent. */
  let pinned: string | undefined;
  const run = options.run;
  const offered =
    options.restricted?.tools ??
    (options.planRun !== undefined
      ? TOOLS.filter((tool) =>
          (options.planPurpose === 'ask' ? ASK_RUN_TOOLS : PLAN_RUN_TOOLS).includes(tool.name),
        )
      : run === undefined
        ? TOOLS
        : [...TOOLS, ...RUN_TOOLS]);
  for (const tool of offered) {
    const reads = readsOnly(tool);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: inputSchema(tool, !!options.restricted),
        annotations: reads
          ? {
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false,
            }
          : {
              readOnlyHint: false,
              destructiveHint: tool.replaces !== undefined,
              idempotentHint: false,
              openWorldHint: false,
            },
      },
      async (args, context) => {
        try {
          if (
            options.restricted &&
            Object.keys(args).some((key) => !Object.hasOwn(toolInput(tool).properties ?? {}, key))
          ) {
            throw fail(
              'INVALID_INPUT',
              'This credential does not allow those arguments.',
              'Use only the listed tool fields.',
            );
          }
          const { actor: asked, ...given } = args;
          const input = tool.inRun === true ? { ...given, run } : given;
          const actor = resolveAgent({
            fixed: options.actor,
            asked,
            client: clientName(server, context),
            pinned,
          });
          pinned = actor;
          const session = options.session();
          const warnings: string[] = [];
          const call: Call = async (operation, given) => {
            options.restricted?.authorizeOperation(operation.name, given);
            if (options.readOnly && !operation.readOnly)
              throw fail(
                'NO_ACCESS',
                'This project is read-only.',
                'Restore it or obtain write access.',
              );
            const result = await execute(operation, session, actor, given);
            for (const warning of result.warnings) {
              if (!warnings.includes(warning)) warnings.push(warning);
            }
            return result.value;
          };
          const answer = await tool.run(call, input);
          await options.onCall?.(tool.name, actor, session);
          // A run's tools answer the agent's CLI in JSON, which a warning would break.
          if (tool.inRun === true) return text(answer);
          const notes = warnings.map((warning) => `Warning: ${visible(forAgents(warning))}`);
          return text(notes.length === 0 ? answer : `${answer}\n\n${notes.join('\n')}`);
        } catch (error) {
          if (!isClaraError(error)) options.onBug?.(error);
          if (
            options.restricted &&
            (!isClaraError(error) ||
              ['INTERNAL', 'STORAGE_ERROR', 'GITHUB_ERROR', 'GIT_ERROR'].includes(error.code))
          ) {
            return refusal(
              tool,
              fail(
                'STORAGE_ERROR',
                'The project could not complete this operation.',
                'Retry or contact the administrator.',
              ),
            );
          }
          return refusal(tool, error);
        }
      },
    );
  }
  if (!options.restricted) {
    registerResources(server, {
      session: options.session,
      actor: (context) =>
        resolveAgent({ fixed: options.actor, client: clientName(server, context), pinned }),
      onBug: options.onBug,
    });
    registerPrompts(server);
  }
  return server;
}
