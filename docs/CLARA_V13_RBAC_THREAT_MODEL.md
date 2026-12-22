# v1.3 permission and threat model

**Trust boundaries:** browser/client, GitHub identity provider, application server, private data repo, and independent MCP agent. Browser-supplied role, username, slug, actor, URL path and body are never authority. The server uses a current ACL snapshot and immutable GitHub ID. Human identities have no storage credentials.

| Threat | Control and evidence |
|---|---|
| Uninvited user, login rename, impersonation | invitation tied to numeric provider ID, expiry and active status; state/PKCE, secure encrypted session; signed synthetic OAuth and invalid-state tests. |
| Lateral project read/write, nested ID mismatch | canProject/canWorkspace and project-to-workspace lookup, neutral missing scope, allowlisted project ops and safe prefix validation, per-request ref. Direct REST, MCP and forged-assignee tests. |
| Escalation via member role or admin management | only owner can appoint/demote admins; global admins create workspaces/projects; scoped managers grant ordinary users only; last-owner protected. User cannot create/see org directory. |
| Revocation race / stale cookie | current account version, fresh ACL and commit CAS. Concurrent revocation blocks stale commit. Agent credential revoked on access loss; no old PAT fallback. Logout revokes all sessions for account. |
| Data exposure through time/logs/CSV | ordinary native time data filtered to own actor or explicit historical mapping; no other person's notes in reports; activity time/config/check events withheld; report authorization and formula escape. |
| Credential theft | no human repo token, storage token server-only and restricted to numeric repo ID; scoped MCP high-entropy secret shown once; digest at rest. Expiry/rotation/revocation and server-only keys. Never log bearer or OAuth token; don't put keys in source. |
| Prompt-injected agent requests | MCP explicit allowlist per scope, fixed agent actor, unknown tools/fields refused; no grant, command, resource subscription, human time or review/approval tools. |
| CSRF and open redirects | exact HTTPS configured origin for cookie mutations, SameSite cookie, OAuth sealed state+PKCE, safe internal hash-return allowlist. Bearer endpoints validate Origin if present. |
| Stale client data after scope change | native project switch reloads app; scoped events return one snapshot then reauthorize. Already viewed data cannot be recalled. The next request denies revoked scope. |
| Malformed/corrupt storage and provider outages | validated manifest/references/schema, branch pinned CAS, no auto-init/reset, fail closed; migration rejects unknown manifests/symlinks/log corruption. |
| Resource exhaustion | bounded catalogs and reports, request body limits, isolated burst caps and provider quotas. Cold portfolio request cost and distributed rate limit are outstanding rollout blockers. |

## Permission defaults
Owner (one) and admin can see all organizational scopes. Owner alone controls admin role changes and organization settings. Standard user enters granted scopes only, edits tickets/assigned work and their own time. Workspace/project managers administer explicit scopes, not global directory or workspace/project creation. Archived structures remain readable to authorized roles but cannot be changed; pending timers block archive. No employee ranking or inferred productivity. Existing Git history is not an erasure mechanism.

## Remaining launch gates
This is application-level security with tests in a simulated provider, not an independent penetration test or an operational security certification. Real private repo installation/OAuth consent, employee privacy and hosting eligibility, intentional preview isolation, actual production branch/domain settings, provider quotas, distributed rate limiting, and backup/rollback assessment remain mandatory. Direct backend operator/owner access to Git can bypass application controls; restrict repository collaborators and App installation. Existing arbitrary Markdown and user-visible attachment content should never contain secrets. No owner transfer UI or enterprise SSO. Review allowed agent fields and every new operation before enabling it. Only small authorized noncommercial test data should be used pending release signoff.
