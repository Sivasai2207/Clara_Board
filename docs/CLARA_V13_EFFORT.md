# Clara v1.3: organization effort and worklog correction

This is voluntary logged-work reporting, not attendance, a performance score, or an employee ranking. The organization report uses the same confirmed native Clara worklog stream as the project time screens.

## Report entry points

All paths require an active organization session. Global administration endpoints require Owner/Admin. Workspace effort requires an authorized workspace manager or organization administrator; project effort requires access to that exact project and its workspace. Normal project users get only their own report. Manager reports include their authorized project participants and historical contributors, never another project's data. Unknown or unauthorized scopes are denied without returning counts or names.

- `GET /api/organization/effort`
- `GET /api/organization/effort/person/:uid`
- `GET /api/organization/effort/team/:tid`
- `GET /api/workspaces/:wid/effort`
- `GET /api/workspaces/:wid/projects/:pid/effort`

Append `/export` to any of these paths for a CSV under the same current policy. A version-checked export audit event is committed before CSV bytes are returned; a ref change or access loss fails the export. The same-origin interface initiates exports; cross-site browser navigation is refused. CSV includes project/work item stable references, person display identity, team identity/name, date, confirmed integer minutes, and current status. Private worklog notes, correction notes, tokens, raw session data, and employee secrets are never exported by this route. Text cells are quoted and spreadsheet formula prefixes neutralized.

### Filters and response

Example producer-side URL (fictional IDs):

```
/api/organization/effort?month=2026-10&groupBy=team
/api/organization/effort?start=2026-10-05&end=2026-10-11&groupBy=person
```

Filter keys: `month` (YYYY-MM), or inclusive `start` and `end` (YYYY-MM-DD); `groupBy=team|person|project`; `workspaceId`, `projectId`, `personId`, `teamId`, `status`, `type`, inherited `epic`, `sprint`, `label`. A path's scope cannot be broadened by a query parameter. Portfolio scans omit archived workspaces/projects unless an administrator selects an exact archived project. Unknown or repeated filter keys and malformed ranges are rejected. A maximum 366-day interval is supported per query.

Successful JSON is `{ok:true,value:...}` with:
- period, date/timezone convention, totalMinutes, distinctItems, peopleCount, completedItems, legacyMinutes;
- grouped `rows` containing id, name, minutes, project-aware distinctItems, distinct identified peopleCount, and current completedItems; `people`, `teams`, and `projects` are convenience subsets;
- `days`, Monday-based `weeks`, and work `items` containing projectId/name, ticketId, title, current status, minutes;
- `ownOnly` and authorized filter choices;
- `revision`, `rowCount`, `itemCount`, `nextRowOffset`, `nextItemOffset`. Use `limit` (default 50, max 100), pass exact first-page `revision` along with a nonzero `rowOffset` or `itemOffset`, and reload the report if the revision changed. CSV contains all matching authorized rows up to its safety cap, not just the displayed page.

The convenience grouped subsets and dropdown lists are capped at 100 for the initial small-team release. Use `groupBy` plus the revision-bound page offsets for larger grouped views. Request work is limited to 100,000 source logs/allocated rows and 20,000 CSV rows; narrow project/date scope when limits are reached. Read errors, invalid log data and inconsistent board/catalog identity fail closed instead of reporting zero.

## Calculation

- Confirmed, nondeleted effective log minutes only. Running/pending timers, ticket status duration, assignments and estimates do not imply effort.
- Count a worked item once by `(projectId,ticketId)`, even if two people work on it. Person/team distinct counts therefore need not add to portfolio distinct count. `completedItems` refers to **current** done status among worked items, not a claim about historical completion date.
- Manual date is a stored project-local date. Timer intervals split at local date boundaries using their saved timezone, including daylight-saving changes; integer allocation preserves total duration. Changing current project timezone no longer shifts historical timer allocations in native project views, which now match organization reports. Weeks begin Monday and partial weeks include only requested dates.
- Primary-team history uses inclusive `from`, exclusive `to` calendar dates. Secondary memberships do not duplicate minutes. New worklog add/timer-save stores the resolved primary team id (explicit null for no team) using the authoritative ACL/organization revision. An edit to the work date recomputes team assignment; duration/note edits on the same date preserve it. Team renames affect display label, not historical stable team identity. Archived team history is retained.
- Stable native person actor `gh.<GitHub numeric ID>` is resolved by immutable identity, not mutable login. Legacy actor labels map only via the explicit migration mapping; old unmapped labels are grouped as Legacy / unmapped. They contribute minutes but are not guessed into named people or counted as a known distinct person. Active roster members with no logs have zero effort rows. Historical contributors with logs are kept rather than dropped from totals.
- All authorized board reads are pinned to the same ref as the checked ACL on GitHub, and the final branch head is checked. A write/revocation during generation returns a retryable conflict, not mixed-revision data.

## Worklog corrections and native views

The existing project Time tracking page and ticket Work log panel remain. Global organization administrators may correct another person's date/duration or delete a duplicate entry; regular users and scoped managers may only edit/delete their own logs. The native `worklog.edit` and `worklog.delete` operation schemas accept optional `reason`; trusted organization administration requires a nonempty, max 500-character reason for another author. The activity event preserves the original actor/id, records the actual correcting actor and reason, and is committed with the organization audit event. A cross-author edit cannot overwrite the original private worklog note. Corrections of date preserve normal date validation and historical team reattribution. Deletion is a log tombstone, not erasure. Explicitly mapped legacy authors can edit their own logs without changing original actor attribution.

Native manual/timer requests persist SHA-256 fingerprints of normalized operation and input for new requests. Repeating identical key/payload is idempotent; reusing it with changed payload/action returns conflict. Older events lack fingerprints, so their historical deduplication behavior is preserved without rewriting their bytes.

## Reproducible local validation

```bash
npx vitest run test/unit/organization-effort.test.ts test/unit/time-tracking.test.ts
```

Synthetic acceptance fixture: 22 weekdays in October 2026 × 360 minutes = 7,920 minutes (132h). Team A: 4,320 minutes (72h), Team B: 3,600 minutes (60h); 22 distinct tasks. API aggregate, daily/weekly sums, work-item totals, and CSV reconcile. Tests also cover shared items, identical ticket references in separate projects, secondary/legacy/unassigned identities, old timezone and daylight-saving boundary, immutable frozen team attribution, admin correction reason and private note, normal-user own-only isolation, manager scope, archived-project filtering, stale paging, revocation during report generation, and audited CSV. These are local synthetic tests, not evidence of actual employee work, real GitHub OAuth or live Vercel deployment.
