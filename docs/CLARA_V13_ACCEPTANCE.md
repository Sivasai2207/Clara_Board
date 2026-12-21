# Clara v1.3 acceptance matrix (isolated candidate)

Scope: local x86 cloud, real Chromium against built HTTPS handler, fake GitHub API/OAuth/App token exchange. The user's live GitHub/Vercel/Oracle applications were neither accessed nor changed. Synthetic identities and 22 work items only.

| ID | Result and evidence |
|---|---|
| A01 | Local verified: owner full-width chooser/organization navigation, admin role gate; browser 02, 07, 36, 40; hosted org and routes tests. |
| A02 | Local verified: invite and acceptance, ID binding, login rename, status/expiry, revoke; browser 09–11 and 15b; core/routes tests. Real provider remains untested. |
| A03 | Local verified: unassigned chooser, neutral unrelated scope denied, suspended/unknown denied; browser 15c/15d and backend/MCP tests. |
| A04 | Local verified: workspace/project create UI and cold handler persistence, ordinary/manager denial; browser 03–07, 19; integration tests. |
| A05 | Local verified: explicit/inherited grants and sibling isolation, archive/restore through API; scoped role tests. Assigned members retain read-only archived native board; archived report explicit admin only. |
| A06 | Local verified: organization person grant and project People grant share one ACL; browser 12–15 and 19. |
| A07 | Local verified: restricted roster, managers/candidate checks, normal directory denied; browser 15, 44, routes suite. |
| A08 | Local verified: eligible assignee, unauthorized assignee/foreign scope denied, real ticket create; browser 20–22 and hosted org suite. Existing assignments preserved on revoke. Only registered agent profiles may be newly assigned. |
| A09 | Local verified: owner/admin/manager protections, forged role and session restrictions; route/core/hosted tests. |
| A10 | Local verified: grant revocation redirects existing page; direct deep link and MCP denied; suspension, reactivation/session version tests. Browser 47/48. Already received information cannot be recalled. |
| A11 | Local verified: CAS guard, competing writers, native time payload fingerprint, generic idempotent receipts, provider failures; benchmark verifies all five mutations persisted exactly once with bounded conflict retry. No arbitrary-high concurrency guarantee. |
| A12 | Local substantially verified: direct denied REST operation inventory, wrong workspace/project, event and attachment routes, effort export and MCP. Scope and cache checks; no claim of exhaustive combinations or independent penetration test. |
| A13 | Local verified: legacy/source operation tests; canonical/legacy deep-link handling; broad suite baseline issues disclosed separately. No live user checkout comparison. |
| A14 | Local verified: actual migration CLI dry/copy/validate 116h15m, 22 entries, equal original manifest SHA; invalid input/rollback/DST tests. |
| A15 | Local verified: 22 distinct items, 132h = Team A 72h + Team B 60h; browser 27–30 and 45, exact report/CSV and duplicate-count tests. |
| A16 | Local verified: frozen primary reporting team, legacy/unassigned, effective dates, correction/deletion, shared item, DST and timezone change; effort tests. |
| A17 | Local verified: ordinary own-only, scoped managers and admin historical data; masked notes, export audit/formula escaping; browser 30 and effort suite. |
| A18 | Local verified: real MCP SDK negotiation and scoped read/write/comment; denied other project, human-time and administrative tools; MCP integration tests. |
| A19 | Local verified: expiry, revoke, role/scope/archival, digest-only persistence, invalid/broad tokens, no fallback; MCP suite and redacted UI 31–35. |
| A20 | Local verified: RSA JWT exchange mocked and validated, numeric repo ID/preview guard, state+PKCE, origin/session/tamper/provider errors; real GitHub authorization not run. |
| A21 | Local verified: 320, 390, 768, 1024 and 1440 widths, light/dark, desktop/mobile role forms, proof; not a full accessibility certification or physical-device test. |
| A22 | Local verified: top Add time, actual empty/filled/saved dialog, date/duration, report tabs, admin correction with reason, native time regressions; browser 23–30, 45/46. |
| A23 | **Not run**: real external preview requires owner-authorized separate GitHub App/OAuth/test repo, test users and Vercel settings. No deployment by Dot. |
| A24 | Local gates and regression comparison: see the delivered test results and raw logs. GitHub Actions itself not run; cold large portfolio quota and pre-existing full-suite sandbox failures block production signoff. |

**Release decision:** deliver a preview-only candidate, not a production-ready or externally audited employee portal. Vercel Hobby is subject to its personal/noncommercial eligibility; large cold portfolio reads risk provider rate limits. Actual employee rollout needs real preview, hosting permission, quota mitigation and review.
