# Clara v1.3 API and MCP documentation

This source includes separate, detailed references:
- CLARA_V13_ORGANIZATION_REST.md: identity, organization, People, teams, workspace/project membership and lifecycle, pagination, audit.
- CLARA_V13_EFFORT.md: effort filters, report responses, CSV, corrections, timezone and tests.
- CLARA_V13_MCP.md: project-specific credentials, tool scope matrix, HTTP protocol, OpenCode example, revocation.
- CLARA_V13_OPERATION_POLICY.json: machine-readable inventory of native REST operation capabilities and MCP tool policies.
- REST.md / MCP.md: generated legacy/local operation references. Organization mode does NOT inherit their entire surface; consult the policy inventory.

Native project browser operation URLs retain /api/ops/<name> with X-Clara-Project header identifying an existing authorized project slug. Organization-mode access uses the authenticated stable principal, not headers or input as authority. Canonical browser links use immutable workspace and project IDs. Human clients use the session cookie and exact own-origin for writes; agents use a project-specific application-issued bearer at /api/workspaces/<workspaceId>/projects/<projectId>/mcp. No legacy GitHub PAT authorization in organization mode.

All examples use placeholders, never real tokens. Error bodies carry safe code/message; native legacy responses may retain old fields. Storage/provider failures deny rather than default to access. Remote OAuth discovery and live OpenCode compatibility are not asserted; the bundled MCP SDK modern and legacy protocol tests passed locally.
