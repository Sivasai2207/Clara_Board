# Organization administration API (Clara v1.3 extension)

Organization mode is a single-organization deployment with private workspaces. First verified GitHub sign-in registers an unassigned ordinary user. Administrators grant workspace and project access explicitly. The stable
GitHub numeric ID identifies an account; a change in GitHub login does not change the
membership. The storage app's credentials never go to a browser or an employee.

Use the same-origin application session for these APIs. JSON request bodies are strict;
unexpected fields are rejected. Mutations require the application's exact Origin and
Content-Type: application/json (DELETE without a body is supported where no body is required).
An optional `Idempotency-Key` (8–128 alphanumeric, underscore or hyphen characters) is scoped
to the caller and operation; repeated identical requests may return `{replayed:true}` without
repeating the mutation or revealing the former response. A different body/target with the
same key conflicts. Successful responses are `{"ok":true,"value":...}` and permissions,
validation, storage and conflicts use structured errors.

List endpoints take `limit` (1–100; default 50) and either `cursor` or `offset` (zero-based).
Use the URL-encoded `x-next-cursor` header with the same filters to continue. The cursor
is bound to the storage revision; if data changes mid-pagination, restart from the first
page after the 409. Counts and pagination apply only to the caller's permitted data.
`x-next-offset` is also available for compatibility.

## Organization administration

| Method | Path | Body/filters and result |
|---|---|---|
| GET | /api/organization/overview | Workspace/project/active/pending/unassigned/team counts, recent audit |
| GET | /api/organization/users | q, role, status, team, workspace; users and effective project counts |
| POST | /api/organization/users | githubLogin, optional role (USER or owner-only ADMIN), projectIds, workspaceIds; verified pending invitation |
| GET | /api/organization/users/:uid | user, direct grants, team memberships, effective workspaces and projects |
| PATCH | /api/organization/users/:uid | optional role USER/ADMIN and status ACTIVE/SUSPENDED; owner protected, invited identities must actually sign in |
| POST | /api/organization/invitations/:uid/revoke | {}; revoke pending invitation |
| GET | /api/organization/access | userId, scopeId, scope; direct grants |
| GET | /api/organization/teams | q; teams and current member counts |
| POST | /api/organization/teams | name, optional description |
| GET | /api/organization/teams/:tid | team and effective-dated member records |
| PATCH | /api/organization/teams/:tid | optional name, description, archived |
| POST/PUT | /api/organization/teams/:tid/members/:uid | from, optional to, primary (default true); dates YYYY-MM-DD; from inclusive, to exclusive |
| DELETE | /api/organization/teams/:tid/members/:uid | effectiveTo YYYY-MM-DD; optional expectedFrom YYYY-MM-DD |
| GET | /api/organization/audit | optional action, actor; audit records |
| GET | /api/organization/settings | organization name, timezone, ownerId |
| PATCH | /api/organization/settings | owner-only name and/or timezone |

Invitations expire after seven days. A revoked or expired unverified invitation can be
reissued to the same verified GitHub identity and reuses that internal user ID, replacing
its pending grants with the newly selected explicit grants. A previously verified suspended
account can be reactivated by an authorized admin; it retains approved ACL grants, but
revoked MCP credentials do not revive. Owner role is reserved and cannot be changed via
these endpoints; the owner can appoint/demote admins, other admins cannot.

Team membership intervals do not overlap for the same user/team and there is at most one
primary team on each date. Secondary teams do not contribute an extra primary allocation.
The end date is the **first inactive day** and must follow the start. To end a selected open
row, the portal sends `expectedFrom` with that row’s start. If it is no longer the open row
for this team and person, the request returns 409 without changing history; reload the team
before trying again. Without `expectedFrom`, authorized callers may still shorten the historical
interval that contains the requested end boundary. Archiving preserves history and prevents new memberships.

## Workspace and project administration

| Method | Path | Body and result |
|---|---|---|
| GET | /api/workspaces | visible workspace list, each with filtered projects and capabilities |
| POST | /api/workspaces | name, optional description; admin only |
| GET | /api/workspaces/:wid | authorized workspace and visible projects |
| PATCH | /api/workspaces/:wid | optional name, description, archived; admin only |
| GET | /api/workspaces/:wid/projects | authorized project list |
| POST | /api/workspaces/:wid/projects | name, key, optional timezone and request_id; admin only |
| GET | /api/workspaces/:wid/projects/:pid | project metadata and capabilities |
| PATCH | /api/workspaces/:wid/projects/:pid | optional name, archived, revision; admin only |

The board's native project ID/key and immutable slug stay stable on rename. Project keys
are unique within a workspace; legacy slug aliases remain globally unique. Project init
and organization catalog are committed together. Workspace archive checks active and
pending timers in all constituent projects, and project archive checks its own timers;
archiving leaves board bytes and ACL history intact. Archived scopes cannot acquire new
grants, and they cannot be changed via the board; authorized managers/admins can revoke
their ACLs while archived.

The following routes exist on both workspace and project prefixes
(`/api/workspaces/:wid` and `/api/workspaces/:wid/projects/:pid`):

| Method | Suffix | Body/response |
|---|---|---|
| GET | /members | members with id, name, login, actor, effective role and direct/inherited flags; canGrant, canGrantManager |
| GET | /member-candidates?login=exact-github-login | active eligible users only; permission to grant required |
| PUT | /members/:uid | role MEMBER or MANAGER (administrator only assigns managers) |
| DELETE | /members/:uid | optional cascade (default false). Applies only to workspace revocation; explicit true also removes direct child project grants |

A workspace membership reveals workspace metadata, not every child project. A workspace
manager receives inherited project privileges in that workspace. Project grants provide
ancestral navigation access, not sibling projects. Directory access remains global admin
only; ordinary workspace members see only their own workspace access and may see an
authorized project's active roster. Scoped managers cannot grant global roles, elevate
themselves, manage another manager's grant, or change global administrator access.

Revocation preserves historical assignments and time. It invalidates delegated credentials
when the affected user loses project access. All private-scope lookups verify the nested
parent; guessing another workspace ID or project ID reveals no name or metadata.
All mutations use the version-bound store and audit commit; no success is returned from
a stale authorization after the competing ref has been committed.

## Verification

Run `npx vitest run test/unit/server/organization-routes.test.ts` for actual Hono HTTP
management route calls against the revision-checked memory storage adapter. This uses
synthetic identity injection only in the test harness. It supplements rather than replaces
hosted OAuth/GitHub App integration and browser tests. Covered: owner/admin restrictions,
protected roles, scoped roster/grants, cross-workspace IDOR, duplicate project keys in
distinct workspaces, verified invitation identity, revoke/reinvite, suspension and token
revocation, effective team membership, archive checks with real native running/pending
timers, concurrency, audit denial, pagination and idempotency. See hosted validation
report for provider and real deployment limitations.
