# Clara v1.3 — install, offline migration, preview and release gates

**This is a local candidate, not a Vercel deployment.** It must be reviewed on a separate
feature branch and tested with synthetic data before any actual organization/employee use.
The current canonical application is reported as <https://sai-clara-board.vercel.app/>.
No existing GitHub repository, Vercel settings, Oracle VM, production data or employee
account was modified by these instructions or the local migration tests.

## 1. Hosting and privacy decision (before inviting coworkers)

Vercel's Hobby plan is for personal or noncommercial use; its [terms](https://vercel.com/legal/terms)
and [Hobby plan documentation](https://vercel.com/docs/plans/hobby) are the authority.
Use the existing free account for eligible personal development and fictional testing.
Do **not** assume an employer's internal task/time portal qualifies. Before actual employee
or client work, obtain company approval for data handling and a compliant host. No paid
upgrade, new cloud account, or Oracle VM modification is included. If a company-approved
host cannot support Node/serverless and Git-backed storage, evaluate alternatives separately.
Git-backed data history retains old versions, including removed personal content. Keep
time tracking voluntary and purpose-limited; don't store payroll, HR files, credentials or
confidential company material without approval. Team effort is not a performance score.

## 2. Install and review application code (Mac or Linux)

Use Git and Node.js 22 or newer. Choose the full source archive **or** incremental v1.2→v1.3
patch. Do not apply both. The earlier v1.1/v1.2 patches are already part of this release.

For a clean extracted source checkout:

```sh
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
npm run docs -- --check
npm test -- test/unit/organization-migration.test.ts
npm test
```

For patch integration (the user chooses the actual current branch/commit):

```sh
cd /path/to/Clara_Board
git status --short
git fetch origin
git log -10 --oneline --decorate
# If status isn't empty, save your own work before switching.
git switch -c features/organization-v13 origin/development
git apply --check /path/to/Clara_v1.3_From_v1.2.patch
# Stop if check fails. Review differences instead of forcing the patch.
git apply /path/to/Clara_v1.3_From_v1.2.patch
git diff --check
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
npm run docs -- --check
npm test
```

The candidate was reconstructed from the delivered v1.2 source archive, not a live private
Clara_Board checkout. Verify lineage if your deployed commit includes subsequent changes.
All full-suite failures, even inherited ones, must be understood and resolved for the
release gate; a green focused test is not a substitute for real deployment and full CI.
Keep the normal review path feature → development → main (production), unless you explicitly
change it. GitHub Free private branches may not have required-check enforcement; inspect
CI results manually and do not merge failed checks. Keep build command `npm run build`,
install command `npm ci --ignore-scripts`, output `dist/web`, and framework Other, with
`api/index.mjs` as the Node function. This is not a static-only application.

## 3. Create independent preview identity and storage credentials

Only after owner authorization, prepare an isolated **private** data repository
`Sivasai2207/Clara_Data_Test` (or your own equivalent ending in `_Test`). It must be
initialized on a branch; populate it with synthetic v1.2 exported data as described below.
Do not attach it to your production project or use `Clara_Data` in a preview.

Separate two credentials:

1. **GitHub OAuth app for people to sign in.** In GitHub Settings → Developer settings →
   OAuth Apps, create a new identity-only app with exact isolated preview HTTPS homepage
   and callback `https://YOUR-PREVIEW.vercel.app/api/auth/callback`. Enter its client ID
   and secret only into host secret settings. The organization application requests
   identity rather than private-repository authorization. Verify consent does not request
   `repo`. If it does, stop and inspect deployment/configuration; never reuse the old
   broad OAuth app for employees.
2. **Private GitHub App for storage.** In GitHub Settings → Developer settings →
   GitHub Apps, create a private app installed only on the corresponding data repository.
   Set repository Contents to Read and write, Metadata to Read (GitHub supplies this);
   organization, account, Administration, Workflows, Issues and other permissions remain
   disabled. Disable webhook if the app does not need it. No user authorization
   callback is needed for this installation credential. Install on **Only select
   repositories** → select just `Clara_Data_Test`. Record the app and installation
   numeric IDs. Generate a private key, save it securely on your own computer, and
   paste the PEM contents into the host's secret field (including delimiters/newlines).
   The app uses a short-lived installation access token server-side; no employee needs
   data-repo collaborator access, a shared PAT, or app key. The key is a powerful
   credential; never paste it into chat, a screenshot, code or committed env file.

Official sources: [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app),
[installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation),
[GitHub OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps),
[GitHub users API](https://docs.github.com/en/rest/users/users).
Use separate app installations/keys, OAuth apps and signing secrets for production
and preview. Do not grant the production data repository to the preview storage app.

## 4. Explicit owner bootstrap: verified immutable ID

On your own authorized GitHub environment, verify the current signed-in account through
the authenticated user endpoint; for example, if you have authenticated GitHub CLI:

```sh
gh api user --jq '{id,login}'
```

Compare login against your intended owner account. Record the positive numeric ID as
text. A public username may change; a numeric ID persists. The script performs no checks
against an online identity provider because it is offline. The operator is responsible
for verifying the identity before migration and setting the identical numeric ID in the
host. The first random account to sign in must **not** become owner. There is no open signup,
automatic employee onboarding, or public setup endpoint.

## 5. Offline migration (dry run → independent copy → read-only validation)

Keep the complete Git backup separate. On your authorized local machine, freeze all
writes (UI, agent MCP, automation, old previews) before making a production snapshot.
Do not take these actions in production until the migration gate in section 8.
For rehearsal use only a synthetic v1.2 fixture, never real employee data.

For an approved later backup, create a separate, encrypted/private backup location,
and clone the **data** repository as a mirror. Verify recorded branch/commit and tree
values, retain Git objects/history/attachments, and keep the archived export separate:

```sh
# Example only, on your own machine after separately authorizing access.
umask 077
git clone --mirror git@github.com:Sivasai2207/Clara_Data.git /private/backup/Clara_Data.git
git --git-dir=/private/backup/Clara_Data.git fsck --full
git --git-dir=/private/backup/Clara_Data.git rev-parse refs/heads/main refs/heads/main^{tree}
mkdir /private/backup/v12-export
git --git-dir=/private/backup/Clara_Data.git archive refs/heads/main | tar -x -C /private/backup/v12-export
```

Review export hashes, object counts and layout. If the repository uses Git LFS,
submodules, archive-local filters or special checkout rules, verify actual attachment
bytes and export completeness separately before migration. Do not treat a source
repository or a single `.clara` board as the data root. A v1.2 hosted data root has
`workspace.json` and `projects/<slug>/.clara/`. The script copies all exported files except
top-level `.git` metadata; never preserves machine-local state, never follows filesystem links,
and rejects corrupt catalog, unsafe paths, malformed log/config, missing referenced attachments,
ambiguous identity namespace and pending timers. Requires up to 500 MiB / 100k files;
larger data needs a reviewed streaming migration.

For the synthetic test substitute the exported fixture location. Replace OWNER_ID
and OWNER_LOGIN with the verified preview identity. Run from extracted v1.3 **source** directory:

```sh
node scripts/org-migration.mjs --input /private/backup/v12-export \
  --owner-github-id OWNER_ID --owner-login OWNER_LOGIN --dry-run \
  > /private/backup/migration-dry-run.json

# Read the report. Check every file hash, project ID, ticket counts, legacy actors,
# worklog IDs, dates/timezone and minutes. Resolve active timers before any migration.

node scripts/org-migration.mjs --input /private/backup/v12-export \
  --owner-github-id OWNER_ID --owner-login OWNER_LOGIN \
  --output /private/backup/v13-staged \
  > /private/backup/migration-copy.json

node scripts/org-migration.mjs --input /private/backup/v12-export \
  --owner-github-id OWNER_ID --owner-login OWNER_LOGIN \
  --output /private/backup/v13-staged --validate \
  > /private/backup/migration-validation.json
```

The parent of output must exist; output itself must be new. Do not rerun copy into
the same directory. Use `--validate` for a read-only recheck of the original migration
before any v1.3 writes. A new migration refuses an already migrated input; it does
not duplicate data. Reports contain labels, IDs, usernames and paths, so keep them
private and outside the data repo. The script never pushes, sends HTTP requests,
or changes the original export. IDs and actual board files remain unchanged.
Only two new files are created: `organization/manifest.json` (one owner, one Default
workspace, mappings for every existing project, no grants/teams/tokens) and a migration
audit event `organization/audit/YYYY-MM/<id>.json`. The v1.2 workspace.json and all
project data remain byte-for-byte identical. Historic time entries remain recorded
by original actor and at their original dates/zone. Identical local worklog/event IDs in
different projects are expected and retained; conflicting events within a project are refused.

The script intentionally **does not assume** that a historical actor string equal to your
current GitHub login belongs to you. If you have audited that mapping, add
`--owner-legacy-actor EXACT_OLD_ACTOR` to all three commands. An agent/system actor,
unseen alias, or namespace-colliding alias is refused. Other historical identities remain
Legacy/unmapped and must not silently grant access. This option preserves bytes and adds
an explicit owner mapping and audit event. Other identity remaps need separately reviewed
support. Optional `--name "My Clara"` and `--timezone "America/New_York"` require identical
values across copy/validate. The original per-project timezones are not changed.

Run the synthetic automated migration and backup/restore rehearsal:

```sh
npm test -- test/unit/organization-migration.test.ts
```

To stage for preview, copy the **synthetic** migrated tree into the isolated test repo.
Review all paths and Git diffs; never commit full backup history, credentials or migration
reports. Use one Git commit with data/catalog/manifest/audit (no force-push). For a
later authorized production migration at the exact frozen ref, existing board data is
identical: stage only the new `organization/` directory from the approved copied tree on a
review branch rooted at that exact ref. Recheck branch head and require a normal fast-forward
commit; if the branch moves, freeze/re-export/recalculate rather than forcing it.

## 6. Configure isolated preview host

Use placeholders from `.env.organization.example`. Vercel Project → Settings →
Environment Variables: scope preview settings separately from production settings.

| Name | Isolated preview value |
|---|---|
| CLARA_MODE | organization |
| CLARA_REPO | Sivasai2207/Clara_Data_Test |
| CLARA_REPO_ID | Numeric repository ID verified with `gh api repos/Sivasai2207/Clara_Data_Test --jq .id` |
| CLARA_PREVIEW_REPO | Sivasai2207/Clara_Data_Test |
| CLARA_PREVIEW_REPO_ID | Same numeric test repository ID; never copy production ID |
| CLARA_BRANCH | main (or explicit isolated data branch) |
| CLARA_URL | exact stable HTTPS preview URL, no path |
| CLARA_PUBLIC_READ | false |
| CLARA_OWNER_GITHUB_ID | verified numeric owner ID from step 4 |
| GITHUB_CLIENT_ID | independent identity OAuth ID |
| GITHUB_CLIENT_SECRET | identity OAuth secret |
| CLARA_SECRET | private fresh value from `openssl rand -hex 32` |
| GITHUB_APP_ID | numeric private preview GitHub App ID |
| GITHUB_APP_INSTALLATION_ID | numeric preview app installation ID |
| GITHUB_APP_PRIVATE_KEY | complete private preview PEM |

No `CLARA_ALLOWED_GITHUB_USERS`, `CLARA_PATH`, or employee token is needed in organization
mode. Ensure Preview doesn't inherit production storage credentials. Rotate cookie signing
secret for cutover. GitHub OAuth app callback MUST use the exact canonical HTTPS host.
Never expose secrets in screenshots/logs or browser configuration.
[Vercel environment docs](https://vercel.com/docs/environment-variables).

Preview deployment protection remains enabled. Platform authentication may require
authorized Vercel testers and may block an MCP client; do not share Vercel account
credentials or bypass secrets with employees. If platform protection is unsuitable
for employees, obtain a compliant deployment/hosting decision first; the application
must authenticate every private API request independently. It never relies on Vercel
as a substitute for organization access checks.

## 7. Preview acceptance, including MCP

A Ready deployment or visible login page does **not** prove auth, storage or isolation.
Using separate synthetic GitHub account identities or controlled mock fixtures, check:

- Signed-out/private direct API returns no workspace/people/activity. Unknown identity
  cannot sign in. Owner recognized by immutable ID only.
- Owner sees all workspaces. Ordinary invited user sees only assigned projects and
  no organization directory; no unassigned project names/metadata/attachment URLs leak.
- Owner/Admin create workspace/project; ordinary user cannot do so via direct API.
  Grant/revoke through the directory and project People screen; verify already opened
  tabs and actual API do not retain revoked privileges. Verify roster-scoped assignments.
- Time logs retain history; new entries are attributed to correct account, own time
  visible to ordinary users; authorized manager/team report totals reconcile, CSV
  authorized only. Verify multiple workspaces, mobile/desktop and dark/light.
- Simultaneous edits to one branch do not overwrite; archive blocks unfinished timers;
  relogin after suspension is denied. Confirm no raw secret printed in Git history/audit.
- **MCP:** sign in → Account/integrations → create an application credential for exactly
  one project, default read-only, record it once in your own secret storage. Use
  project's displayed endpoint, not legacy v1.2 GitHub PAT route. For an authorized
  Streamable HTTP client supporting custom headers, use the following concept:

```json
{
  "url": "https://YOUR-PREVIEW.vercel.app/api/workspaces/WORKSPACE_ID/projects/PROJECT_ID/mcp",
  "headers": {"Authorization": "Bearer ${CLARA_PROJECT_TOKEN}"}
}
```

The placeholder is not a real token; substitute with your client's documented secret
reference mechanism. Do not commit credentials. Check actual initialize, tools/list,
permitted read, permitted write only when explicitly scoped, denied human time writes,
denied cross-project endpoint, denied expired/revoked credential, and audited activity.
Client support varies; this HTTP custom-header pattern is not a claim of OAuth 2.1
discovery or live compatibility with OpenCode/ChatGPT/Claude.

If any failure occurs, stop before production. Retain test output and safe logs.
Rotate compromised credentials promptly; revoke old v1.2 repo-wide PATs only after
checking dependencies and separately authorizing changes. No real client credentials
or live OAuth/preview test are part of the offline migration evidence.

## 8. Production and rollback gates (owner-operated, not pre-authorized)

Only after verified source, full CI, security tests, compliant hosting, successful
isolated preview and explicit approval:

1. Confirm the actual production branch/alias/preset and independently verify owner
   identity. Stop writers (including old MCP agents) and prevent old code from
   accepting writes. Record current deployment/ref, backup with full history,
   rehearse migration and validation against a frozen export. Check the migration
   report matches all historical board bytes and totals.
2. Plan a maintenance window and promotion sequence with secrets and storage separated.
   Stage the organization manifest/audit atomically on reviewed data ref, never initialize
   an empty catalog over existing data. Update production env to organization mode using
   *production* private storage app and an independent identity-only OAuth app with exact
   callback `https://sai-clara-board.vercel.app/api/auth/callback`; secret entered directly
   in host. Maintain app-level private access; restrict production deployment to compliant
   approved access. Do not purchase anything or deploy automatically here.
3. Deploy reviewed application version. Verify real owner sign-in, historical read,
   actual APIs, audit, authorized scopes and safe deny with a non-owner account before
   inviting real people. Ensure old broad OAuth/agent route is not active in organization
   mode, and old previews/deployments can't access the v3 data repo with old credentials.
4. **Rollback before any v1.3 writes/users:** Rehearse previous application against
   a separate compatible pre-migration backup. If reverting production is approved,
   use a reviewed forward commit or separate backup target; don't reset or force-push.
5. **After v1.3 writes or invitations:** DO NOT simply repoint v1.2 to v1.3 data. Old code
   has different auth and may expose projects or bypass organization ACL. Place
   affected application in maintenance/read-blocked mode and revoke compromised
   application credentials if needed. Preserve latest v3 ref and backup; prefer a forward
   fix. Any restoration must reconcile post-cutover tasks/time/grants/audit and be
   reviewed by the owner, then verify access denial before reopening. Keep both
   audit history and actual data rather than discarding them.

### Troubleshooting

- Blank/maintenance page: check app build outputs, Vercel function route, correct URL,
  secret presence, and private repo app installation. Do not paste secret values into
  tickets or screenshots. Public repo, absent manifest and mismatched owner ID should
  fail closed, not recreate/reset the data.
- OAuth callback failure: confirm exact host, separate client ID/secret, provider
  consent and signed-in identity. Avoid wildcard callback and broad repo permissions.
- 403 or inaccessible project: check the explicit account status and grant, then
  verify fresh server request. Never fix by granting broad repository rights.
- 409: branch moved or stale edit, refresh and reauthorize; never force reset.
- 503 / quota / timeout: check GitHub installation and rate limits and Vercel usage.
  Do not retry indefinitely; Git storage has finite request/concurrency limits.
- Validate failures: keep both source and output unchanged, inspect the report against
  the frozen ref, and repair source only in a reviewed separate rehearsal.

### Patch identity and staging
The patch was built on the actual delivered v1.2 source ZIP, not a verified live development commit. Verify the baseline and apply-check against a fresh feature branch; if it does not apply cleanly, stop and rebase with the actual source rather than forcing it. Use git apply --index after git apply --check if you want the additions staged (including the placeholder .env.organization.example); otherwise git add -A and git add -f .env.organization.example after confirming it contains placeholders only. Review git diff --cached and never stage real environment secrets. The full source ZIP is an alternative, not a second patch to apply.
