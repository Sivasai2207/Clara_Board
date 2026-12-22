# Clara v1.3 development deployment hardening

## Confirmed defect vs. live status

Before this patch, repository storage verification required that the private repository metadata not report `permissions.push: false`. This is not the fine-grained installation-token grant. In an identical isolated provider fixture, a private matching repository with scoped Contents write and Metadata read but a false role flag produced `GET /api/me → 503 STORAGE_ERROR` on the baseline after two GitHub calls. The patched handler reached the manifest and returned the intended signed-out `401 NOT_SIGNED_IN`. This proves the defect in the code and is consistent with the earlier Vercel trace; it is not proof of the live cause because the live GitHub response is unavailable.

See [GitHub installation token documentation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) and [GitHub Apps REST permission specification](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app). The token request scopes the grant to exactly the configured numeric repository ID and requests only Contents write and Metadata read. The response must contain these exact grants, a nonempty token and non-expiring-soon timestamp; if a repository list is supplied it must contain exactly the requested repository identity. The metadata GET must still verify immutable ID, full name and private visibility. The GitHub write APIs remain authoritative. No repository-role flag is treated as permission. OAuth for human login, owner bootstrap and project ACLs are unchanged. No account settings, data repo, or credentials were changed.

## Safe runtime diagnosis

Filter private Vercel Runtime Logs for `[clara organization storage]`. Public errors stay generic; the prefix is followed by only a static stage code and, for an HTTP failure, the status number. Don't copy raw provider bodies, secrets, keys, headers, or cookies.

| Stage | Check in the appropriate environment |
| --- | --- |
| TOKEN_NETWORK / TOKEN_HTTP | Provider reachability, app/installation mapping, selected repo and exact App grants. On 429, wait and check quota rather than replacing credentials. |
| TOKEN_JSON / TOKEN_VALUE_OR_EXPIRY | The provider response was malformed or its expiry is unsafe. Check provider and clock. |
| TOKEN_PERMISSIONS / TOKEN_REPOSITORIES | The returned grant or listed repository does not match the narrow request. Do not broaden app permissions. |
| REPOSITORY_NETWORK / REPOSITORY_HTTP / REPOSITORY_JSON | Verify provider and a readable repository via the scoped App installation. A metadata 401 invalidates the cached token for the next request. |
| REPOSITORY_IDENTITY / REPOSITORY_VISIBILITY | Confirm exact numeric ID and name; storage must be private. Never point dev at prod. |
| SNAPSHOT_UNAVAILABLE | Grant and repository validation passed. Check data branch, manifest/schema, owner ID and current provider response. Do not initialize empty production data. |

## Pipeline and security gates

Use the existing `check` job and Git integration: local branch → PR to `development` → required check → dedicated dev deploy → owner-approved smoke → release PR to `main` → CI → automatic production alias. The patch adds provider regressions to the required targeted test command and keeps the existing full suite. Do not relax Vercel protection. Authenticate in the browser directly if needed; never put OTPs in chat. Neither a mocked test nor a Ready deployment proves real OAuth or GitHub data access.

Preview branch scoped variables: CLARA_MODE, CLARA_REPO, CLARA_REPO_ID, CLARA_PREVIEW_REPO, CLARA_PREVIEW_REPO_ID, CLARA_BRANCH, CLARA_URL, CLARA_PUBLIC_READ, CLARA_OWNER_GITHUB_ID, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, CLARA_SECRET, GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY. Production omits the two preview-only repo variables and supplies the separate approved production repository, branch, URL and credentials. For actual values and safe browser-side actions see the operator checklist in the evidence bundle; don't copy secrets to code.

Production migration requires separate approval, independent mirror backup and restore verification, source-ref/owner checks, freeze/reconcile of writers, and a green verified dev run. Keep the current production site untouched meanwhile. Revert via a normal PR for a dev-only regression; after production v1.3 writes, don't silently repoint older code to migrated active data or discard newer data. Freeze and reconcile first. Cross-organization MCP is not available in this single-organization application; scoped project MCP and denial are tested instead.
