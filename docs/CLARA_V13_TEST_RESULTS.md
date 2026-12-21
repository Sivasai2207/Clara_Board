# Clara v1.3 isolated validation report

## Executive decision
**Preview-only candidate; do not deploy to production or onboard real employees yet.** The core v1.3 organization, RBAC, workspace/project UI, team reporting, worklogs, migration and scoped MCP workflows are implemented and locally exercised. Production accounts, repo, live domain, Oracle VM, billing and real employee data were not accessed or modified. The user-reported live v1.2 commit was not independently fetched; the patch is based on the exact delivered v1.2 source ZIP.

## Verified checks
- 267/267 focused tests across 23 files pass (organization core, real bundled hosted handler, REST, MCP, migration, effort, native time, legacy hosted/storage/web/security checks).
- Full v1.2 baseline on this sandbox: 5,136 pass, 180 fail, 29 skip (295 files).
- Full v1.3 candidate on the same sandbox: 5,199 pass, 180 fail, 29 skip (301 files).
- Named failing test set unchanged: zero added failure names, zero removed. Broad suite is **not green**; no skip/failure was concealed. Three interim regressions (static network allowlist for new GitHub-only host, CLI hint naming, activity pagination timing) were addressed and rechecked before the final broad run. Environment-sensitive CLI tests discover a synthetic parent /tmp/.clara, agent/profile differences and restricted network-interface calls; the baseline reproduces the failures. Run full CI on the actual clean checkout and require green before release.
- Typecheck, build, generated docs check and lint (27 warnings, informational diagnostics; no errors) pass. Web first-load 91.5 KB gzip against 100 KB, organization view lazy chunks under 60 KB. Node 24.24.0 cloud x86; Node 22 deployment must be checked in authorized preview.
- Browser: 8 workflow groups pass, 0 JavaScript page errors, 74 real screenshots and 75-page visual proof. Owner, invited user, unassigned user and restricted employee flows; central and project grants; desktop/mobile theme and viewport checks; native Add time; credential reveal masked and revocation; revoked deep link. The first expense/time values in the screenshots are synthetic study/work entries, not actual employee effort.
- Migration actual CLI dry-run, copy, validate: 22 logs / 116h15m, original bytes verified; exact synthetic v1.2 backup and migrated data included.
- MCP modern and legacy protocol negotiation, permitted reads/writes/comments and denied operations/foreign scopes, revoked/expired/suspended credentials, fixed AGENT identity and no human time or authorization tools. No real OpenCode remote or Vercel connection.
- Organization effort: 22 weekdays × 6h = 132h, 22 unique work items, Team A 72h, Team B 60h, own-only view 72h for Alice. Two people logging a shared work item count once globally; migration totals retained; integer minutes, local calendar date/DST, team snapshot, edited/deleted time and formula-safe CSV tested.

## Representative scale
The included benchmark uses a simulated GitHub repository (20 users, 5 workspaces, 20 projects, 1,000 work items, 5,000 worklogs, 300,000 minutes). Five concurrent ticket writes persisted exactly once after one confirmed-conflict retry. Look at organization-benchmark-final.json for measured durations and request counts. A cold organization report required roughly 1,047 counted Git requests, plus token/metadata requests. Warm requests were much smaller. The mock does not prove latency or quotas in the cloud. GitHub's documented secondary rate limits create a serious cold-report scaling risk: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api . This needs an index/quota mitigation and real preview benchmark before scaled employee use. CLI timing budget initially exceeded under simultaneous tests; the idle recheck passed on both baseline and candidate (candidate cold CLI 55.1ms vs 100ms, warm 1,000-ticket list 193.1ms vs 200ms, package 1.21MB vs 3MB). First uncached list 279.8ms is reported over the warm budget by upstream design. See both raw budget logs.

## Remaining limits and gates
- A23 real isolated preview is not run; separate private GitHub App, identity-only OAuth, preview numeric repository ID, test users, and environment settings need owner authorization.
- A24 cannot be called fully green because the broad baseline failures and scale gate remain; real GitHub Actions are unverified.
- Vercel Hobby personal/noncommercial eligibility: https://vercel.com/legal/terms . Obtain employer approval and a hosting decision before coworker onboarding; no purchase or plan change made.
- One organization, no public signup/owner transfer/enterprise SSO; no distributed quota or independent penetration test. Local ephemeral rate caps and CAS are tested, not a claim of large-company scalability. Ordinary members can read their explicitly granted archived native board but not write; archived effort requires explicit admin choice.
- High-entropy MCP token shown once, optional own-time scope not enabled; live remote OAuth flows for other clients not supported.
- An active timer belonging to a newly revoked member remains in history; access revocation never waits on their timer. Archival blocks until an authorized operator resolves unfinished time safely. Do not silently grant them access back. A scoped administrative timer-resolution workflow is a future enhancement.
- Visual proof includes emulated viewport widths, not actual physical phones; full WCAG audit and all permutations of data sizes are not established.

See CLARA_V13_ACCEPTANCE.md for A01–A24, CLARA_V13_INSTALL_DEPLOY.md for safe preview installation, and the evidence ZIP for raw logs and fixture hashes.
