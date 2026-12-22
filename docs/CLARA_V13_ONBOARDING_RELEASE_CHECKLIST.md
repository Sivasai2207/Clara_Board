# Clara v1.3: onboarding and session release checklist

Scope: isolated development first, no changes to either Oracle VM. The previous development fix at `8b62391` is independent. Do not promote anything to production until the final development candidate and existing infrastructure gates are green.

## Verified on the isolated development candidate

Node 22 typecheck, lint, build and generated-doc checks passed. 125 targeted tests passed, including bundled app handlers, invitation identity and scope, private sign-in history, exact simulated expiry, migration, MCP and legacy functionality. The real Chromium test against a local HTTPS application with fake GitHub OAuth passed eight end-to-end workflows with no uncaught JavaScript errors and 82 screenshots. A separate simulated-clock mobile proof verified reauthentication after idle expiry. The two independent minute checks reconciled all 22 dated work items to **115h 45m**. Existing deployment and live release steps below are a separate gate, not implied by local proof.

## People and account access

- [ ] People uses a person/group icon on desktop and mobile, not the run/play icon.
- [ ] As owner/admin, open People → **Add user**. Enter a valid GitHub username for an account that has never used Clara. Clara resolves it to the immutable numeric GitHub ID, rejects invalid or duplicate accounts, and does not grant any workspace or project rights by default. Existing role restrictions remain in force.
- [ ] Copy the sign-in link and open it in a separate browser session. It points to the same Clara environment, contains no credential, and does not grant access if forwarded. No invitation email or GitHub notification is sent and no repository membership is added; the owner shares the link.
- [ ] A new, verified GitHub identity signs in as an active, unassigned user and appears exactly once in Organization → People. Verify projects and administrator features stay inaccessible, including through direct URLs and APIs.
- [ ] Grant that exact GitHub account access to one project in Organization → People. The user refreshes access in the same session and sees only the assigned project. An administrator may still invite someone before their first sign-in.
- [ ] Verify a forwarded link, a different GitHub account, an expired invitation, a revoked invitation, and a suspended user never gain access. Test username rename against the same numeric GitHub ID. Verify withdrawing a grant takes effect on refresh and API calls.
- [ ] Attempt to open an unassigned workspace and a made-up ID. Display a plain denial and **Return to home** to the base URL. Use the workspace name only when the browser already has an authorized name; never reveal guessed/private workspace names in the response.
- [ ] Verify mobile navigation, accessible labels and keyboard use for the People menu, Add user, copy link, empty workspace screen, access denial and home navigation.

## Sessions and history

- [ ] Account shows recent successful GitHub sign-ins for the current user only, newest first, with no IP addresses, tokens or secret values. Verify empty and pre-upgrade history states. Confirm the existing audit trail still records successful sign-ins and invitation acceptance.
- [ ] Confirm one hour of inactivity requires fresh GitHub OAuth; background polling, idle tabs and refresh requests alone do not extend it. Check 59 minutes, exact expiry, active use, expiry across tabs/reload, and absolute session duration. GitHub may recognize an existing GitHub session rather than prompting for a password; Clara still requires a fresh OAuth flow.
- [ ] Logout, suspension and auth-version revocation still invalidate access. Expired and suspended invitations cannot be bypassed by public registration. Old waiting-only sessions must sign in again unless completing a valid invitation. Automatic registration reserves 50 account slots for invitations; returning members can still sign in.
- [ ] Confirm same-origin session-change requests, no cross-origin credential renewal, no token in URLs, and graceful reauthentication from a deep link.

## Regression and promotion

- [ ] Rerun typecheck, lint, production build, CI and desktop/mobile browser acceptance. Recheck owner, regular member, zero-access member and workspace manager; project list/board/ticket details/worklog form; saved worklog and daily/weekly/monthly roll-ups; existing data migration and MCP read-only smoke.
- [ ] Push the exact validated change to a feature branch. Merge into development only after required checks; confirm exact deployment SHA, preview settings, and live staging smoke. Use a separate test GitHub account for live invite/access/role verification; synthetic tests are not a substitute for that final check.
- [ ] Confirm a maintenance window and freeze writers at cutover. Verify the independent full Git backup and restore of private production data, matching the frozen main SHA. Compare and revalidate the draft migration without rewriting original data. Configure separate production-only storage and OAuth credentials securely.
- [ ] Only then merge the approved data migration and the latest green development → main release PR following the runbook. Confirm production Vercel is Ready at the exact release SHA and run the verified post-deploy smoke test before resuming writes.

## Cost and hosting

Copying and manually sharing a Clara sign-in link does not need email delivery, a paid invite service, or paid GitHub repository membership. Normal hosting quotas and deployment-protection rules still apply. The Clara link does not bypass Vercel authentication; for the protected Hobby preview, Vercel documents one external collaborator at a time. Hobby is for personal/non-commercial use, not workplace deployment. Do not disable protection to make the demo work.

- [Vercel preview sharing](https://vercel.com/docs/deployments/sharing-deployments)
- [Vercel terms](https://vercel.com/legal/terms)
- [GitHub REST API: Get a user](https://docs.github.com/en/rest/users/users#get-a-user)
