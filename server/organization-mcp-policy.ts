/** Explicit policy for application-issued project credentials; never inherit the stdio tool set. */

import { fail } from '../library/errors.js';
import { RUN_TOOLS, TOOLS, type ToolSpec, toolInput } from '../mcp/tools.js';

export const MCP_SCOPES = ['tickets:read', 'tickets:write', 'comments:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];
export const MCP_DEFAULT_SCOPE: McpScope = 'tickets:read';

interface Policy {
  scope: McpScope;
  operations: readonly string[];
  omit?: readonly string[];
}
/** Unknown tool names and operation names default to deny. Mixed-purpose tools stay disabled. */
export const ORG_MCP_POLICY: Readonly<Record<string, Policy>> = Object.freeze({
  clara_project: {
    scope: 'tickets:read',
    operations: ['project.show', 'idea.get', 'ticket.list', 'ticket.next'],
    omit: ['time'],
  },
  clara_list: { scope: 'tickets:read', operations: ['ticket.list'] },
  clara_get: { scope: 'tickets:read', operations: ['ticket.get'] },
  clara_next: { scope: 'tickets:read', operations: ['ticket.next'] },
  clara_sprint: { scope: 'tickets:read', operations: ['sprint.show'] },
  clara_create: {
    scope: 'tickets:write',
    operations: ['ticket.create'],
    omit: ['assignee', 'status', 'repos', 'model', 'effort'],
  },
  clara_update: {
    scope: 'tickets:write',
    operations: ['ticket.update'],
    omit: ['branch', 'pr', 'repos', 'model', 'effort'],
  },
  clara_comment: { scope: 'comments:write', operations: ['ticket.comment'] },
});
export function organizationTools(scopes: readonly string[]): ToolSpec[] {
  const result: ToolSpec[] = [];
  for (const original of TOOLS) {
    const rule = ORG_MCP_POLICY[original.name];
    if (!rule || !scopes.includes(rule.scope)) continue;
    const input = toolInput(original);
    const properties = Object.fromEntries(
      Object.entries(input.properties ?? {}).filter(([field]) => !rule.omit?.includes(field)),
    );
    result.push({
      ...original,
      operations: original.operations.filter((op) => rule.operations.includes(op.name)),
      input: {
        ...input,
        properties,
        required: (input.required ?? []).filter((key) => Object.hasOwn(properties, key)),
        additionalProperties: false,
      },
      ...(original.name === 'clara_project'
        ? {
            description:
              'Project summary, idea, and ticket counts. Human time logs are not exposed to MCP.',
          }
        : {}),
      ...(original.name === 'clara_create'
        ? {
            description:
              'Create an unassigned backlog ticket for this project. A person can later assign and schedule it.',
          }
        : {}),
    });
  }
  return result;
}
export function authorizeMcpOperation(
  scopes: readonly string[],
  name: string,
  input: Record<string, unknown>,
): void {
  const matching = Object.values(ORG_MCP_POLICY).find(
    (rule) => scopes.includes(rule.scope) && rule.operations.includes(name),
  );
  if (!matching || matching.omit?.some((field) => Object.hasOwn(input, field))) {
    throw fail(
      'NO_ACCESS',
      'The credential does not allow this operation.',
      'Choose a permitted project tool.',
    );
  }
}

/** Exhaustive audit inventory over the legacy registry, including explicitly unavailable tools. */
export const ORG_MCP_INVENTORY = [...TOOLS, ...RUN_TOOLS].map((tool) => {
  const policy = ORG_MCP_POLICY[tool.name];
  return {
    tool: tool.name,
    requiredScope: policy?.scope ?? null,
    roles: policy ? ['OWNER', 'ADMIN', 'USER'] : [],
    projectResolution: policy ? 'credential.projectId+workspaceId+currentACL' : null,
    operations: tool.operations.map((operation) => ({
      name: operation.name,
      readOnly: operation.readOnly,
      allowed: policy?.operations.includes(operation.name) ?? false,
    })),
    deniedFields: policy?.omit ?? [],
    sideEffects: !policy
      ? 'denied'
      : policy.scope === 'tickets:read'
        ? 'read audit only'
        : 'native project write + atomic audit',
    output: !policy ? 'none' : 'native rendered tool text (no raw storage or secrets)',
  };
});
