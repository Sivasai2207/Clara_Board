# Acceptance report — v1.2 implementation candidate

Environment: isolated Dot cloud Linux x86-64, Node 24.24.0, Chromium 158.x. No Oracle VM, live GitHub repo, production Vercel or real phone touched. All project names/tickets/time durations in screenshots are fictional fixture records. Built hosted handler with mock GitHub API and local HTTPS simulated OAuth exchange. A browser really interacted with Clara's native components. Real Vercel/OAuth is pending.

| Requirement | Result | Evidence / remaining work |
|---|---|---|
| Reconstruct v1.1 from pinned upstream and exact patch | PASS | Upstream and reconstructed hashes in architecture notes; SHA verified before apply. |
| Local v1.1 build and project/time behavior | PASS | Before proof, after proof; legacy hosted and local browser regressions. |
| One hosted app with independent GitHub-backed project roots | PASS (mock) | Catalog, real built handler and atomic Git commits in fake GitHub; no new server/db dependency. |
| Initialize workspace from empty initialized repo | PASS (mock) | Sign in, explicit initialization, empty workspace screenshots. Existing or malformed index refused. |
| Create two projects from browser; no per-project configuration | PASS (mock) | Empty/filled/created AI and Maya screenshots. First ticket/time entered through UI, remaining fixture through scoped API. |
| Third project, rename, archive, restore | PASS (mock) | Third project UI, before/after, original ID/slug preserved; read-only archived workspace. |
| Private repo and owner authentication | PASS (mock) | Wrong account, missing token, public repo, read-only owner, invalid configuration, preview using production rejected. Actual OAuth consent not run. |
| Scoped API/MCP route & project identity | PASS (mock) | Missing/invalid/traversal project refused, cross-project ticket fails, scoped protocol tests create/read through both endpoints. Repo-level PAT limitations disclosed. |
| Race handling, idempotency, no overwrite | PASS (mock) | Distinct concurrent creates both persist, duplicate key only one, same request retry safe, mismatched retry refused, stale catalog revision refused. Archive guard uses same-ref CAS. More exhaustive high-load/concurrent archive+write stress is NOT RUN. |
| Data persistence across fresh handler, switch, refresh/deep link | PASS (mock) | Fresh built-handler instance reads same fake GitHub; full navigation resets old state. Browser back unsaved form retention is PARTIAL (full reload discards ephemeral input). |
| Migration and rollback | PASS (synthetic dry-run and offline copy) | SHA manifest and byte-compared copy. No live migration, real data restore NOT RUN. |
| Single top Add time | PASS | Desktop/mobile before/after, single CTA, no bottom duplicate, ticket panel retains native Log time. |
| Selected date and weekly cell; future refusal | PASS | Actual selected October 8, weekly item prefill, future disabled with reason, Escape/focus, successful save and delete. |
| Native design and responsive 320/390/768/1024/1440/2048 | PASS (emulated) | Before/after actual local app light/dark empty and populated; tables local scroll, no overall overflow. Hosted app also desktop 1440/2048 and 390 mobile. Full keyboard/assistive-tech/physical device audit NOT RUN. |
| AI month 22 days/22 tickets 2–8h each | PASS | 6975 minutes = 116h15m; five week totals 13h, 27h15m, 29h45m, 24h30m, 21h45m. Planned 132h, remaining 23h45m, done 15/22. |
| Maya Dec and lifetime math | PASS (mock + browser) | 180m month, weeks 35/145m, 235m lifetime, 125m remaining, 2/3 done, estimate 360m. +25 → 205m → edit 210m → delete 180m, AI 6975m unchanged. |
| Time views and export | PASS | Monthly/Weekly/Overview/Work logs/Roadmap; exact totals; CSV escaped formula, offline retry, static snapshot no network/mutation. Not every >25-row paging/filter combination individually browser-tested. |
| Timer switching and resilience | PASS core | Running AI timer shown on Maya, return/stop/review/discard; no cross-project logs, fresh actual local restart active timer, review Save reachable at 320/390, offline edit retention, guard archive active timer. Hosted timer finalization after cross-project switch was not separately browser-tested; native time unit and local timer behavior retained. |
| DST/date and permissions | PASS targeted | Native model/unit suite, date bounds, duplicate and human-only writes. Physical-device DST, every leap/year boundary and multiple actor stress not exhaustively run. |
| Hosted error states | PASS mock | Unconfigured workspace returns error, empty distinct, invalid catalog, 429 and wrong account. Real Vercel logs/preview errors NOT RUN. |
| Security and supply chain | PASS focused | Existing pinned actions, lockfile, no dependency additions. Upstream release/publish workflows disabled; tests verify actual sole CI has read-only permissions and branch check; historical release invariants still tested against inert examples. No security audit of real production config. |
| Performance / free tier | PASS build budget, partial live cost | Under 100 KB initial gzip. Mock request counts reported in browser result; live rate limits, billing and performance not measured. No paid infrastructure added. |
| Source package, incremental patch | PASS once package verification recorded | Standalone full source with lockfile, license, validated build; incremental patch against exact v1.1 tree. No production integration performed. |
| CI pipeline | PROPOSED AND LOCALLY VERIFIED GATES | CI YAML created; exact action pins. GitHub Actions actual run NOT RUN; full test gate remains blocking on failures. |
| Full upstream regression | NOT ALL GREEN | Baseline itself fails in this environment. Review raw logs, final focused suite and exact broad outcomes in bundled report; do not merge until explained and verified on target CI. |
| Real deployment and owner devices | NOT RUN | Preview and production Vercel, real GitHub OAuth/PAT, Mac/phone and OpenCode client require owner-authorized live trial. No Oracle VM is needed for design. |

The module is an integration candidate: implementation and isolated core proof are done, not production certification. No claim that every acceptance criterion passed.
