# Clara engineering and release standard

Use this mandatory council for every feature, fix, correction, refactor, infrastructure change and release. Apply the engineering, Ponytail and Karpathy skills. Start from the smallest input that defines the goal; consider the whole lifecycle, not just the happy path. Do not change existing production data or Oracle VMs during testing.

## Council and independent QA

1. **Architect:** inspect the existing system first. Define the scope, affected surfaces, data and security implications, design tradeoffs and testable acceptance criteria.
2. **Senior Developer:** challenge the design, compare simpler alternatives and propose the smallest complete implementation. Surface feasibility risks and agree on a plan with the architect.
3. **Engineering Manager:** independently challenge both proposals and check consistency across the product. Resolve disagreements by revising the plan, not by overruling dissent. Record each member’s position, the agreed implementation, acceptance matrix and release gates. All three must agree before coding. The developer implements only that plan; material changes go back to the council.
4. **Independent QA Tester (not a council member):** after implementation, test the agreed criteria independently from the developer, through the actual user entry points. Cover positive, negative, boundary, permissions/security, persistence, concurrency, failure/recovery, mobile, accessibility and regression scenarios. Record evidence or explain why a dimension does not apply. Return failures for fixes and retest; untested is not passed.
5. **Release decision:** the manager checks the independent evidence against every acceptance criterion and the release gates below. Failed or missing required checks block promotion. Verify the exact deployed revision and live behavior in development. Promote to production only when authorized and all gates pass.

For the manager and coding roles, prefer GPT-6.3 Astra at its highest supported reasoning effort. If unavailable, use the strongest available model at its highest supported effort and report the actual fallback. Model choice does not relax the gates.

## Every feature

1. Clarify only decisions that materially affect the user's intent. Document the assumptions, all actions (create/read/edit/remove), default and empty states, cancellation, invalid input, and recovery from stale or failed requests.
2. Design data model and access rules before UI. Never leave security to the client. Test roles, ownership, inherited and direct rights, cross-project access, revoked access, and concurrent changes.
3. The council agrees on API/UI behavior and acceptance criteria before coding. Document significant risks and revisit material deviations. Maintain consistent navigation and responsive styling.
4. Build in the isolated cloud checkout, using synthetic data. Run typecheck, lint, build, targeted unit and integration tests, and real desktop/mobile browser workflows with screenshots. Include before entry, before submission, after submission and refresh where applicable. Fix failures; don't mark unexecuted scenarios as passing.
5. Feature branch → PR to development → required CI → deployment smoke test. Verify the exact commit and stable development URL. Production release is development → main only after relevant verified gates. Keep environments and credentials separate, preserve existing data, and have a rollback target.
6. Report completed, in-progress, and genuinely blocked steps independently. Never claim real external-account or live service validation from a fake-provider test.

## People and project access acceptance

- Organization People: add an account by immutable GitHub identity and default to no access unless explicit projects are selected; a project picker shows all eligible projects and current direct selections, effective access, and inherited provenance. Edit, select additional projects, remove direct grants; save atomically with revision protection. Cancel, duplicates, invalid/archived scopes, and conflicts leave data unchanged.
- Organization roles: OWNER is the single immutable Super Admin bound to the configured numeric GitHub ID. ADMIN can manage ordinary organizational operations and other non-owner accounts; never demote, suspend, delete, replace, or revoke the owner's credentials. Self role changes remain guarded. ADMIN has effective all-project access and direct selections are separate; demotion does not erase direct grants or workspace inheritance.
- Project People: add an existing account, edit and remove a direct role, explain inherited access, and provide organization-level Manage user for admins. Organization admins may explicitly invite a new GitHub user and assign the current project; project-only managers may not invite org users or modify organization role. An invited user's project rights activate only after identity verification.
- Confirm role changes, cancellation, persisted selection after refresh, denied sibling access, same/different GitHub identity, mobile layout and keyboard use, archived behavior, effective grant removal vs inherited retention, preserved assignments/history, and MCP revocation only when authorization is lost.
