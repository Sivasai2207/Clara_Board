# Clara v1.3 — Scoped MCP access

Organization mode adds application-issued bearer credentials. Legacy single-user/workspace GitHub PAT MCP and local CLI/stdio are unchanged outside organization mode; in organization mode both old hosted MCP paths are denied. This feature does not provide a GitHub repository token, remote OAuth broker, or shell access.

## Set up a coding agent after an authorized preview passes

1. Sign into the isolated Clara preview with the intended GitHub test account. It needs active membership in the target project (owner, global admin, workspace manager, project manager or member).
2. Open **Account → MCP integrations** and create a credential for one project. Pick only the scopes needed, name it for the agent, and select expiry (default 30 days, maximum 90).
3. Copy the single-use secret immediately into the client's supported secrets mechanism. The page will not show it again. The hostname must match the deployment you actually tested, and the endpoint ends in the immutable workspace and project IDs:
   `https://PREVIEW.EXAMPLE/api/workspaces/WORKSPACE_ID/projects/PROJECT_ID/mcp`.
4. For OpenCode **V2**, the current [official MCP configuration guide](https://opencode.ai/docs/mcp-servers/) uses `mcp.servers`, a remote URL, literal `oauth: false` for header credentials, and environment substitution. The following example contains placeholders, not a real token.

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "mcp": {
       "servers": {
         "clara-learning": {
           "type": "remote",
           "url": "https://PREVIEW.EXAMPLE/api/workspaces/WORKSPACE_ID/projects/PROJECT_ID/mcp",
           "oauth": false,
           "headers": {
             "Authorization": "Bearer {env:CLARA_LEARNING_TOKEN}"
           }
         }
       }
     }
   }
   ```

   Older OpenCode V1 configuration placed the server name directly inside `mcp` rather than inside `servers`. Check the actual installed version and its schema. Inject the environment variable securely before launching OpenCode (for interactive shells, `read -rs CLARA_LEARNING_TOKEN; export CLARA_LEARNING_TOKEN` avoids echoing the secret or typing it in command history). Do not save a literal secret in a Git-tracked config. Use a different environment variable and credential for a second project.
5. Run `opencode mcp list`, then ask the agent to list work items using the Clara server. For a read-only token, no write tools should appear. Test project-specific wrong endpoint, then revoke the credential and retry. No tool may log human work hours.
6. Revoke compromised/unneeded credentials from Account, or ask the portal owner/admin. Create another credential rather than extending/sharing the old secret.

The configuration above follows the official current docs, **not a claim that OpenCode, ChatGPT or Claude has been tested live**. The automated test uses the installed TypeScript MCP client v2.4.0 on local isolated Hono routes, with both modern 2026-07-28 and legacy sessionless Streamable HTTP. The actual user's device, Vercel domain, OAuth and client installation must be tested in an authorized preview. Browser-based clients requiring OAuth 2.1 resource metadata/authorization/discovery are not supported by this bearer-header release. Do not give a client your GitHub PAT or bypass deployment protection to make it work.

## Credential API

All cookie-authenticated writes require same-origin JSON from the app. Responses do not include digest or storage secrets, and carry `Cache-Control: private, no-store`.

| Method | Path | Result |
|---|---|---|
| GET | `/api/account/mcp-credentials?limit=50&cursor=...` | Your credential metadata array; optional nextCursor in envelope |
| POST | `/api/account/mcp-credentials` | New one-time token and relative endpoint; 201 |
| DELETE | `/api/account/mcp-credentials/:id` | Revoke your credential; repeat does not re-enable it |
| GET | `/api/organization/users/:uid/mcp-credentials` | Owner may inspect another account's metadata; Admin may inspect own and ordinary user credentials |
| POST | `/api/organization/users/:uid/mcp-credentials/:id/revoke` | Owner may revoke another account's credential; Admin may revoke own and ordinary-user credentials; ordinary user cannot use organization routes |
| POST | `/api/workspaces/:wid/projects/:pid/mcp` | Streamable HTTP MCP RPC; requires project-specific Authorization: Bearer header, not cookie or GitHub token |

Create request:

```json
{
  "projectId": "UUID_FROM_AUTHORIZED_PROJECT",
  "label": "Learning coding agent",
  "scopes": ["tickets:read"],
  "expiryDays": 30
}
```

Response envelope:

```json
{
  "ok": true,
  "value": {
    "credential": {
      "id": "UUID",
      "userId": "UUID",
      "projectId": "UUID",
      "label": "Learning coding agent",
      "scopes": ["tickets:read"],
      "createdAt": "2026-12-21T12:00:00.000Z",
      "expiresAt": "2027-01-20T12:00:00.000Z",
      "endpoint": "/api/workspaces/WORKSPACE_ID/projects/PROJECT_ID/mcp"
    },
    "token": "ONE_TIME_SECRET_PLACEHOLDER",
    "endpoint": "/api/workspaces/WORKSPACE_ID/projects/PROJECT_ID/mcp"
  }
}
```

An optional `Idempotency-Key` (8–128 alphanumeric/underscore/dash characters) prevents duplicate creation. Successful requests store only a hash and generic acknowledgment; duplicate keys return 409 with instructions to refresh/revoke if the one-time secret was lost. A new key creates a distinct credential. Never record the original response in logs, screenshots, production audit, bug reports or browser storage.

Known invalid/expired/revoked bearer → 401. Unknown or unauthorized workspace/project or suspended principal → generic 404. The route denies cross-origin requests when an Origin is provided, bounds POST bodies, disallows batches and subscription methods, and returns 405 for GET/DELETE transport requests; this server is deliberately stateless. Legacy transport can encode a terminal result as a one-event SSE response. Modern **JSON response mode** emits the terminal result only; mid-call notifications are intentionally unavailable. The local SDK warns about this limitation on construction. No live subscription receives board changes, time records or private details.

## Exact scoped tool policy

The implementation's machine-readable explicit allowlist lives in `server/organization-mcp-policy.ts`, and the runtime gate checks **both registered tool and individual operation**. New/unrecognized tools and operation names default to deny. All calls resolve an immutable project UUID in a known workspace; no caller can set the repository, user, actor, storage root, cross-project target or authorization role. Every allowed scope is limited to an active principal with that specific project's access.

| Tool | Scope | Operations | Result/side effect |
|---|---|---|---|
| clara_project | tickets:read | project.show, idea.get, ticket.list, ticket.next | Scoped summary/idea, status counts; time argument removed |
| clara_list | tickets:read | ticket.list | Within-project ticket search, bounded rendered list |
| clara_get | tickets:read | ticket.get | One scoped ticket's content and dependency context |
| clara_next | tickets:read | ticket.next | Suggested ready ticket in scope |
| clara_sprint | tickets:read | sprint.show | One scoped sprint and its item summary |
| clara_create | tickets:write | ticket.create | New unassigned backlog item; no assignee/status override or repo/model/effort fields |
| clara_update | tickets:write | ticket.update | Native ticket fields only; no branch, PR, repo/model/effort references, assignee or lifecycle bypass |
| clara_comment | comments:write | ticket.comment | Scoped comment attributed to the credential |

The following legacy tools are intentionally unavailable: `clara_context` (broad brain/conventions content), `clara_claim`, `clara_release`, `clara_checkpoint`, `clara_block`, `clara_complete` (lifecycle/dispatch/verification), `clara_review` (approval), `clara_plan_propose`, `clara_schedule` (mixed planning/orchestration), `clara_standup` (broad aggregate), `clara_brain` (mixed-purpose repository/docs access), and `clara_permission` (local run authorization). No prompts/resources are registered in this mode. Human time records, team/organization directories, account settings, grant management, exports, arbitrary file/command execution and admin endpoints are **not MCP tools**. The optional future `time:read:own` is not issued in this candidate; no human time flows through remote MCP.

Native ticket creation, update and comment business rules remain the same shared operations used by Clara; organization mode further restricts fields. Agent events carry a fixed identity based on credential ID, never an editable human actor. Atomic board writes include a credential-aware audit record. Successful data-read tool calls append audit at the current revision, rechecking token validity and permission before returning results. A read started before revoke may complete only under the documented linearization rule; a revoked credential cannot obtain a subsequent fresh result. There is no secret in audit. Failed/denied calls are not added to Git (unauthenticated denial logging should be bounded at an approved gateway to avoid amplifying attacks). A no-change native mutation does not write a board/audit commit.

## Security and quota limits

- The secret has 256 random bits, a UUID prefix, and a SHA-256 digest stored in the private organization data repo. Comparisons use constant-time digest comparison. The lifetime of an issued token is no more than 90 days; expiry, revocation, project loss, archive and suspension are enforced independently on every request. Issuance/revocation use current account/session version and a Git compare-and-swap transaction; no stale cookie request may commit after a session is revoked.
- Current positive permission is never taken from the token alone or an old role claim; the server rechecks the authoritative organization snapshot. A credential remains scoped even when a user becomes admin. Reauthorize and resolve the immutable scope before touching project storage. Concurrent revoke that wins the ref update prevents a stale data write.
- The store caps active credentials at 12 per user, issuance at 5 per minute per user (durable), and refuses additional creation before the organization exceeds 4,500 historic records. Lists default to 50 and max 100, and are filtered before cursor paging. Warm-process per-credential rate limit is 60 requests/min, per-user 120/min, overall MCP route 300/min. **These last three are isolate-local burst limits, not global quotas across Vercel instances.** Add an approved distributed/gateway limit for untrusted internet-scale deployments; measure GitHub quotas as part of preview acceptance.
- No project token is persisted in a browser cache, audit, commit, screenshot or response other than the one-time issuance. A response lost after commit cannot be reconstructed: revoke the unused token and issue another.
- Credential user has no direct repository access. GitHub App's installation token is separate server-only storage authority and must never be passed to clients.
- Make authorization, token parsing and error messages fail closed, cap request bodies, reject foreign Origin, and never enable a subscription stream simply because the SDK supports it.

## Verification

Run:
```sh
npx vitest run test/integration/organization-mcp.test.ts
```

This tests Hono HTTP routing, actual MCP SDK/client tool negotiation, native ticket engine, memory-backed OrgStore with the actual organization board session and ACL revision guards, wrong project/workspace, legacy/modern protocol, hidden tools, stale write/read revoke races, suspended/expired credentials, actor/time overrides, read/write scope, one-time issuance, administrative revocation, paging and rate limits. Actual GitHub App, Vercel, and OpenCode need the separate real-preview test before rollout.

References: [MCP specifications](https://modelcontextprotocol.io/specification/), [TypeScript SDK v2 migration](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2), [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/). Documentation checked December 21, 2026.
