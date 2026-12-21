# Clara personal workspace v1.2 — architecture and discovery

This is a custom extension of Apache-2.0 Clara 1.1.0, not an upstream release. The v1.1 time tracking patch is already included. Source baseline upstream `06f8293bada8c3a19249d870629a4e8b6d444e5e`, reconstructed v1.1 commit `1b53fb1205e4890c4151ed192d0cbaa1260cc3b4`, tree `9eee983de7d6ff50bf4d1cc05769a16358e5ad17`. The supplied patch SHA-256 is `e249c6a941bafb93eb7cbccfa7296abb0489ae2f3b1fcfbad58a37a68761db48`. No private user repo checked out.

## Source map and decisions

- `server/hosted-entry.ts` + `api/index.mjs` retain the existing fetch handler, static output, and Vercel routing. `server/hosted.ts` owns OAuth state, encrypted HTTP-only cookie, allowlisted login, configured repo verification and scoped session creation. Explicit opt-in `CLARA_MODE=workspace`; legacy mode remains default.
- Native local project discovery (Projects view, `server/app.ts` routes and CLI local storage) assumes machine directories and separate ports/keys, not GitHub storage. It stays unchanged. Hosted uses a small separate catalog and a native-style landing using existing project cards, dialogs, inputs and buttons. The original board views and state machine are reused.
- `library/storage/github.ts` already supports repository root or a nested board path and compare-and-swap Git ref updates. `library/storage/workspace.ts` implements strict catalog validation, bounded idempotency, initial board generation via **native** project.init + time.settings in memory, then atomic catalog/board commit. Memory is disposable staging only; authoritative writes are committed to GitHub. The scoped wrapper checks catalog status, identity and same-ref version before any board commit. The native operation engine retries conflicts; in-flight writes cannot commit after a competing archive at a newer ref.
- `web/main.tsx` probes the lightweight workspace endpoint, then loads the existing app with board context or workspace landing. `web/client/http.ts` pins every API request and SSE stream to the immutable page project slug. Browser project changes are full navigation, so old store, dialogs, filters, cached attachments and streams cannot bleed. Native hash-route navigation is unchanged. The project header links to workspace. All board operations continue through the existing operation registry. Project-specific URL is query before hash, e.g. `/?project=ai-engineer-preparation#/time` and `/?project=maya-ai#/ticket/MAYA-1`. This is deliberately simpler than a global mutable active project.
- `web/views/time/time.tsx` uses one top Add time, selected-date/cell context, disabled future dates, readable detail, compact empty state, native report styles. Common logger, timer and worklog components extracted into `web/views/time/common.tsx` to restore lazy loading. No new dependency or changes to math/storage semantics.
- Native MCP agent identity policy stays in `mcp/server.ts`. Hosted workspace MCP is `/api/projects/<slug>/mcp`, authenticates with bearer token and checks owner/private repo. Agent worklog/timer writes remain unavailable. Read-only/archived contexts cannot execute mutations. No remote machine agent execution.
- `.github/workflows/ci.yml` is a narrowed personal repo workflow. Upstream publication/Pages/board sync and other repo-specific workflows retained as inert text examples, not installed live.

## Data and API

One configured private repository, one branch, one workspace catalog at `workspace.json`:
```
workspace.json
projects/ai-engineer-preparation/.clara/config.json
projects/ai-engineer-preparation/.clara/tickets/AIENG-1.md
projects/ai-engineer-preparation/.clara/activity/2026-12.jsonl
projects/maya-ai/.clara/config.json
...
```
Catalog v1 contains projects with stable UUID, immutable normalized slug and key, display name, archived flag, creation timestamp and revision, plus bounded idempotency request history. Root derived solely from validated slug. No raw path, repo, branch or actor accepted from clients. Catalog limit 100 projects, 10,000 operation requests, 3 million text characters. Unique slugs (suffix generated on colliding normalized names), unique case-normalized key. Native key grammar supports 2–8 letters/digits starting with a letter. No hard deletion or path rename. Rename uses a single ref commit updating board config + catalog; archived board readable; cannot archive with active/pending timers or corrupt activity. Existing standalone .clara data is never auto-migrated. Use offline migration script on backup only.

- GET `/api/workspace`: configured owner cookie; initialized flag, list and canChange. Uninitialized catalog is different from missing branch/repository/malformed catalog.
- POST `/api/workspace`: own-origin cookie plus JSON `{"action":"initialize","input":{}}`. Create input `{name,key,timezone,request_id}`. Rename `{slug,revision,name,request_id}`; archive/restore `{slug,revision,request_id}`. Same request ID + original payload is safe to retry; changed payload rejected.
- Board requests keep `/api/session`, `/api/ops/<operation>`, `/api/events`, attachments, etc. In workspace mode, **X-Clara-Project: <slug>** must be set. Missing or unknown slug refuses; no default fallback. Page URLs store slug before hash; agents use route, not header.
- GET `/api/workspace/timers` returns only the signed-in person's running/pending timer metadata across active projects. UI checks on page entry and visibility change, not every second. It reads logs sequentially (bounded by catalog limit); larger workspaces should optimize this into a transactional timer index before scaling. Per-project/person single timer policy, not one global timer. Finalized logs count only in original project. No background server ticking.
- Legacy single board: `CLARA_MODE=board` (or unset), original `CLARA_PATH`; original `/api/mcp`.
- GitHub OAuth app uses broad `repo` scope, though adapter confines its own operations to configured repo. Fine-grained agent PAT is repo-wide, not a project authorization boundary. Owner allowlist is a single account (case-insensitive). Wrong account, public repo, token/access failure, unknown slug, cross-site writes fail closed. Sealed cookie expires after upstream session lifetime. CSRF checks Origin and Sec-Fetch-Site for mutations. No token in URLs, browser JS, or data files. Vercel external protection is additive, not a substitute for app auth.

## Limits and validation

Real GitHub/Vercel, OAuth consent and external deployment protection are NOT tested; isolated built handler used mock GitHub, fake OAuth exchange and local TLS. No Oracle or production services touched. A cold handler was recreated while mock GitHub retained Git objects; this is not a real cloud cold-start benchmark. Workspace index and event log reads have explicit bounds but per-period server-side pagination of the full time ledger is not implemented. Browser refresh after archiving is required to hide write affordances in already-open tabs; backend guards reject actual writes immediately. Full switch intentionally reloads rather than preserving unsaved ephemeral filters or modals; dialog blocks sidebar navigation, browser back/refresh can lose unsaved input. Real-device accessibility and live environment remain pending.

## Cost

One Vercel Hobby app, one private data repo; zero paid components added. Personal/noncommercial and subject to actual free quotas. Browser test counted 30 mock quota-consuming GitHub requests for project creation and opening, 6 for a manual log and refresh; counts reflect the fake adapter and cache/SSE timing, not guaranteed live charges or latency. First-load budget below 100 KB gzip, no per-second GitHub writes. No app deployment is triggered by a data commit because the repositories are separate, **provided** the Vercel integration is connected only to source.

Sources checked 2026-12-21: [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Vercel Git](https://vercel.com/docs/git), [environment variables](https://vercel.com/docs/environment-variables), [deployment protection](https://vercel.com/docs/deployment-protection), [GitHub OAuth scope](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).
