# Clara engineering and release standard

Owner direction: work from minimal input, consider the whole lifecycle (not just the happy path), and use three independent roles. The senior software engineer proposes implementation; the senior architect reviews data, scope, authorization and tradeoffs; the senior tester develops acceptance and regression coverage. Resolve disagreements before implementation. See issues through development and CI before release; do not change existing production data or Oracle VMs during testing.

## Every feature

1. Clarify only decisions that materially affect the user's intent. Document the assumptions, all actions (create/read/edit/remove), default and empty states, cancellation, invalid input, and recovery from stale or failed requests.
2. Design data model and access rules before UI. Never leave security to the client. Test roles, ownership, inherited and direct rights, cross-project access, revoked access, and concurrent changes.
3. Engineer, architect, and tester agree on API/UI behavior and acceptance criteria; document significant risks and any deviation. Maintain consistent navigation and responsive styling.
4. Build in the isolated cloud checkout, using synthetic data. Run typecheck, lint, build, targeted unit and integration tests, and real desktop/mobile browser workflows with screenshots. Include before entry, before submission, after submission and refresh where applicable. Fix failures; don't mark unexecuted scenarios as passing.
5. Feature branch → PR to development → required CI → deployment smoke test. Verify the exact commit and stable development URL. Production release is development → main only after relevant verified gates. Keep environments and credentials separate, preserve existing data, and have a rollback target.
6. Report completed, in-progress, and genuinely blocked steps independently. Never claim real external-account or live service validation from a fake-provider test.

## People and project access acceptance

- Organization People: add an account by immutable GitHub identity and default to no access unless explicit projects are selected; a project picker shows all eligible projects and current direct selections, effective access, and inherited provenance. Edit, select additional projects, remove direct grants; save atomically with revision protection. Cancel, duplicates, invalid/archived scopes, and conflicts leave data unchanged.
- Organization roles: OWNER is the single immutable Super Admin bound to the configured numeric GitHub ID. ADMIN can manage ordinary organizational operations and other non-owner accounts; never demote, suspend, delete, replace, or revoke the owner's credentials. Self role changes remain guarded. ADMIN has effective all-project access and direct selections are separate; demotion does not erase direct grants or workspace inheritance.
- Project People: add an existing account, edit and remove a direct role, explain inherited access, and provide organization-level Manage user for admins. Organization admins may explicitly invite a new GitHub user and assign the current project; project-only managers may not invite org users or modify organization role. An invited user's project rights activate only after identity verification.
- Confirm role changes, cancellation, persisted selection after refresh, denied sibling access, same/different GitHub identity, mobile layout and keyboard use, archived behavior, effective grant removal vs inherited retention, preserved assignments/history, and MCP revocation only when authorization is lost. 
