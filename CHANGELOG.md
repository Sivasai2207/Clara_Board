# Changelog

All notable changes to Clara. The format follows [Keep a Changelog](https://keepachangelog.com),
and versions follow [Semantic Versioning](https://semver.org). Once releases begin, this file
is written by release-please from the commit history.

## 1.1.0 (2026-12-12)

### Added

- A hosted board opens read-only to someone GitHub lets read the repository but not push to:
  the page says so and draws no control that changes the board, and a change is refused
  with the reason (#7).
- `conductor.land_per: epic` lands an epic as one pull request: its tickets branch from
  `clara/epic/<id>` and merge into it on approval, and approving the last one opens one pull
  request into the base branch, listing each ticket, or merges it. `clara land <epic>` lands one
  by hand. The default, `ticket`, is unchanged (#6).

### Security

- An interactive chat from `clara start` no longer loads the repository's own
  `.claude/settings.json`, `.claude/settings.local.json` or `.mcp.json` until a person here
  trusted them with `clara trust`. Until then it starts without them, as a headless run does,
  and says so. A chat on another agent, such as Codex, is refused until the files that agent
  loads by itself are trusted, as its runs are (D-180).
- An agent's shell command such as `git log >&2file` is refused. Bash reads it as a write to a
  file named `2file`; it was taken for a copy of another stream, like `>&2`.

### Fixed

- A chat started with `clara start` opens its pull request into the board's
  `conductor.base_branch`, with `gh pr create --base`. It used to go to the repository's
  default branch (#6).

## 1.0.0 (2026-11-30)

The first stable release, and the repository is public. From here, a change that breaks the
board's file format, a command, an MCP tool or a name the library exports raises the major
version; the board's files carry a format version, and `clara migrate` moves them forward.

### Changed

- The README and the website compare Clara with Backlog.md, Vibe Kanban and Multica on more
  than where the board lives: the second brain, the memory written for you, what a new chat
  starts with, the checks before review, insights, importers, and accounts and telemetry, each
  from the other project's own README, read again on 2026-11-30 (`docs/VERIFIED.md`).
- The README's memory paragraph says what the brain now writes by itself, and its figures count
  102 operations and the five kinds of note the brain writes.
- The docs say which agents' adapters have run against the real program: Claude Code's has
  worked a ticket end to end; the others are written from each tool's documentation and marked
  "not yet run".
- The GitHub Action can be used as `sherwinvishesh/clara/action@v1`.
- Security fixes go into the newest 1.x release.

## 0.5.0 (2026-11-28)

### Added

- Insights counts tokens (D-176): each ticket's, each week's by model as a chart, and a table
  per agent and model joining chats and headless runs, as Claude Code's transcript and the
  runs reported them, never an estimate. It also gives how long the work waited for a person.
  The ticket's chat line and the log say what a chat used.
- A new board's Home lists the first steps, each with its button, ticked from the board as
  they are done (D-175). `clara init` names `clara serve --open` first.
- The brain remembers by itself (D-171). Handing a ticket in writes a conversation note in
  `conversations/`: the summary, files, checks, the questions and their answers, and the review
  notes, linked to the ticket, its epic and the people, with a round for each hand-in. Starting
  a sprint writes its planning note in `meetings/`, closing it a retro note, applying a plan a
  note in `phases/` for each sprint, and `clara standup --save` the day's note in `daily/`.
  `brain.remember: false` turns them off.
- `clara meeting "Sprint 2 planning" --type planning --with ana,raj --from notes.md` files a
  meeting in the brain, linked to the people and tickets it names; `clara_brain` takes it as
  `capture`, for notes a person pastes into a chat.
- A chat's first message carries the brain: the status page's `## Now` and the notes that bear
  on the ticket, its epic and what it builds on, inside the context budget.
- `clara start` on a chat that was closed tells it what people did on the ticket meanwhile.
- `clara brain init` lays down a note in each folder and one per repository the tickets name,
  and a chat can run it; the Brain page has a "Set up the brain" button.
- `clara_schedule` lets a planning chat move tickets, apply the plan the person agreed to, and
  make, start and close sprints, each logged as the agent (D-173). An agent applies a plan only
  with the person's words, which the log shows. In Claude Code, the plugin also makes the
  session's `clara` commands the agent's, not the person's.
- Start in terminal opens a terminal on Linux and a console on Windows (D-172).
- The Plan page says what to tell Claude Code to plan, with a button that copies it.
- `clara refine [ids]` asks an agent to rewrite tickets people wrote, with acceptance criteria,
  as a plan to review; applying it keeps the first wording in the ticket's Original section.
  With no ids it takes the unassigned raw tickets in the backlog and todo, up to twenty.
- The ticket page marks a ticket nobody refined, has a "Refine with Claude" button that runs
  `clara refine` in a terminal, and folds the original wording under the description.
- Release, Due, Parent, Branch, Pull request and Repositories fold behind "More fields" on a
  ticket that leaves them empty.
- A Why line on the ticket page sends its reason with the next change to priority, points or
  sprint, and the activity shows it.
- A going run has a Stop button on its page, and the review room lists GitHub's checks by name
  and links to the ticket's chat and run.
- The palette finds epics, sprints, the brain's notes and each section of Settings.
- The tab's title counts the tickets waiting on the person: "(2) clara · Clara".
- Grey bars stand where a part of a page is still loading, instead of a blank.
- A Clara link at the foot of the sidebar opens the website.
- A chart with one day on it says the trend takes a few days, and a forecast from fewer than
  three tickets done says it is a rough guess.
- The brain is an editor. New note starts a note, meeting, decision, person or phase from a
  template; a note can be renamed or moved, and every `[[link]]` to it follows in the same
  commit, or deleted, which Undo brings back. The brief, the status page, the index and the log
  are edited in place, never moved. `brain.rename` and `brain.delete` are on every door.
- Typing `[[` in a note offers the notes by name, chosen with the arrow keys and Enter.
- Find in the brain reads what the notes say, and the tree and the graph keep what it finds.
- The graph zooms with a pinch, pins a note where it is dropped with a double-click, and walks
  from note to linked note with the arrow keys.
- Open in Obsidian opens a note in Obsidian, when the board's folder is one of its vaults.
- `clara init --private`, or `clara config brain.private true`, keeps the board on this
  machine: the repository's `.gitignore` leaves it out.

### Changed

- `clara_knowledge_propose` is `clara_brain` with action `propose`, so the tools stay twenty.
- The brain's Refresh is Sync: it pulls what the team pushed, commits the board's waiting
  files and pushes them when the branch tracks a remote one. A person's own commits are left
  for them to push, and a private board is only pulled.
- The board's six columns share the width, so all of them show at 1440 pixels; Lanes offers
  only what the cards differ in.
- The project brief reads at a reading width, the Settings key shows as text rather than a
  locked field, and empty pages place their message alike.
- The website opens on a half-minute trailer of the board at work, then the pitch and the five
  rules Clara holds a team of agents to; the README's GIF is cut from the same tour. The
  site's Docs link opens the rendered docs, and `npm run site` builds the site to look at.

## 0.4.0 (2026-11-26)

### Changed

- `clara init` sends tickets nobody is assigned to the coding agent it finds on the machine,
  Claude Code first, as one routing rule in `config.json`, so `clara start` and `clara work`
  have an agent from the first ticket. It says which in its summary.
- `clara init` in a repository with no `origin` remote sets approval to merge the work into
  the checkout (`conductor.on_approve: merge`), since there is nowhere to open a pull request.
  With a remote it opens one, as before. The summary says which.
- `clara complete`, run on a ticket's branch, hands in that branch as well as the commit, as
  the MCP tool does, so approving has the branch to merge.
- The README and the website lead with guardrails and memory for AI-written code beside the
  second brain, load their pictures and documents from the website so they show on npm, and
  the package's homepage is the website.

## 0.3.0 (2026-11-26)

### Added

- `clara start <id>` at a terminal opens a chat on the ticket (D-158): Claude Code, in the
  ticket's worktree and branch, holding the ticket, with what the board has on it as the first
  message and the working agreement as its rules. It pushes the branch, opens the pull request
  and hands the ticket in; it may not merge, force-push or push to the base branch. `--model`
  and `--effort` choose how it runs, and default to the ones the ticket names. Starting the
  ticket again carries the chat on; `--new` opens a fresh one; `--headless` keeps the run
  nobody types in.
- Chats on Codex, Gemini CLI, Cursor, Copilot and Antigravity with `clara start <id> --agent
  <name>`, or the agent picker on a ticket's page (D-169). Each gets the same rules and first
  message, and only the flags its own documentation gives.
- `clara chats` lists the chats on this machine, and the board shows them: a dot on a ticket's
  card while a chat is on it, the Agents page, and whether Claude Code is working or waiting
  for you, from its hooks.
- A ticket's page opens with its work: the agent, model and effort, Start in terminal (macOS;
  it opens Terminal or iTerm on `clara start` with checked values only, D-159) and the command
  to copy.
- A ticket has a model and an effort, and a plan suggests both for each story.
- A refined ticket keeps what the person first wrote in an Original section (D-160); `clara
  edit --refine`, and `refine: true` for a chat. `is:raw` finds tickets nobody refined.
- An edit, a move and a sprint change record the values before and the reason given (`--why`),
  and the timeline says what changed from what (D-161).
- Pull requests: `clara prs`, and `clara serve` and `clara sync` ask `gh` about the pull request
  of each ticket in progress or in review. A merged pull request approves its ticket
  (`review.merged_pr_approves`, on by default), and approving a ticket whose pull request is
  open merges it (D-162). The ticket page shows the pull request as a link with its state.
- The second brain (D-165): every Markdown file in `.clara` is a note, linked with
  `[[wikilinks]]` and ticket ids. `clara brain` searches, reads, writes and maps them, a chat
  has the `clara_brain` tool, and the Brain page draws them as one graph with a file tree and
  an editor. A ticket may name the repositories its work is in.
- `clara projects` lists every Clara project on this machine, and `--open` serves them all from
  one `clara serve` (D-166).
- `clara retro` and the board's How the work went: rework, time in each status, estimates
  against time, sprint scope, and chats by model and effort, in hours (D-168).
- The Clara skill is written to `skills/clara/`, where `npx skills add sherwinvishesh/clara`
  installs it from once the repository is public (D-167).

### Changed

- The board's pages are Home, Board, Backlog, Sprint, Agents, Review, Insights, Project,
  Brain, Activity and Settings (D-164). Runs is now Agents; Idea and Docs are Project; Graph is
  a way of looking at the Board. Old addresses open their new place.
- The skill and the MCP instructions plan with the person: the brief first, then a plan with a
  model and effort for each story, a chat per ticket, and the pull request as the review.

## 0.2.0 (2026-11-25)

### Changed

- Agents run the board for the person they work with (D-157). An agent may now do everything
  a person does except approve: make the board, write the idea, plan, create, assign, edit
  and archive tickets, plan sprints, change settings, answer a blocked ticket, install the
  git hooks and the GitHub workflows, and start runs. Work in review still reaches done only
  when a person approves it, or, in `review.mode: gates`, when the checks they trusted pass.
  An agent may not change `review`, may not change the checks while they approve work, and
  still cannot trust the board's commands. An agent in a run Clara started does not start
  more runs, change settings, answer runs' questions or accept knowledge.
- The skill and the MCP instructions tell an agent to set the board up and run it itself
  rather than hand the person commands to paste.
- `clara serve --open` lets an agent open the board in the person's browser without ever
  seeing its key (D-156).

### Fixed

- The installed package carries the docs that help, hints and tool descriptions point to
  (D-155).
- Refusing an agent's claim of a backlog ticket names the move the agent may make.

## 0.1.0 (2026-11-25)

### Added

- Project foundations: TypeScript in strict mode, the build, the test runner with a coverage
  gate, performance and size budgets, and `npm run ci`, which runs every gate CI runs.
- `clara --version`.
- The library, importable as `clara-ipm` (runs anywhere) and `clara-ipm/node` (adds disk storage):
  - the model of tickets, sprints, releases, agents, views and events, with JSON Schemas
    published as `clara-ipm/schemas/<name>.schema.json` that state Clara's own rules, so a file
    a schema accepts is a file Clara reads;
  - the `.clara` file format: Markdown with front matter and a JSON Lines activity log,
    written deterministically, read back exactly, with unknown keys kept and format
    migrations;
  - memory storage, and disk storage with a cross-process lock, a journal that finishes or
    discards a commit a crash interrupted, and paths that cannot leave `.clara`;
  - the rules of the board: one holder per claim, dependencies, readiness, review modes,
    ranks, epics, sprints and mentions;
  - the query language, from `status:todo` to `is:ready label:auth updated<7d sort:-priority`;
  - 45 operations in one registry, each with an input schema, retried on conflict and
    recorded in the activity log, which replays to the board and can undo;
  - doctor, which finds and repairs what a merge or a hand edit broke.
- The command line, `clara` (also installed as `clara-ipm`), with a command for every board
  operation people use:
  - setting up and keeping a board well: `init`, `doctor --fix`, `migrate`, `config`, and
    completion scripts for bash, zsh and fish;
  - tickets from idea to done: `add`, `show`, `list` with the query language, `edit`, `move`,
    `claim`, `block` and `answer`, `comment`, `checkpoint`, `complete`, `link`, `rank`,
    `archive` and `restore`, `open` in your editor, and `undo`, of your last change or of the
    one `--change` names;
  - review: `approve`, `request-changes` and `reject`, and `verify`, which runs the board's
    checks on the current commit; with `review.mode: gates` the work is approved when they
    pass;
  - the flow of work: `next`, `board`, `inbox`, `standup`, `log`, `search` and `status`, and
    `clara` on its own for what needs you;
  - sprints and releases, from `sprint create` to `release ship`;
  - help for every command with an example, a suggestion for every typo, `--json` for
    scripts with errors as JSON on stderr, exit codes a script can rely on, colour that
    respects `NO_COLOR`, and `-C` to work on a board elsewhere.
- Trust for a board's commands: nothing a repository names runs until a person on this
  machine has read it and said yes with `clara trust`, and Clara asks again when a command
  changes. Agents cannot give trust.
- What a check prints is kept only when it fails, with secret values and token shapes hidden.
- The security model, `docs/SECURITY-MODEL.md`, with a test for each promise it makes, and
  `SECURITY.md` for reporting a problem.
- A release workflow a person starts, which runs every gate and publishes with provenance.
- The agents' door:
  - `clara mcp`, an MCP server on standard input and output with 16 tools, 3 resources and
    4 prompts (`docs/MCP.md`). Everything that arrives over it acts as an agent; a rule that
    says no is a tool error with the next step; no tool deletes anything;
  - one working agreement of ten rules, given to every agent by the MCP server, the skill,
    the plugin and the block in `AGENTS.md`, and what the board says fenced as information,
    not instructions;
  - context packs: everything a ticket needs, within a size budget (`clara context`,
    `clara_context`), with the playbooks and decisions that bear on it;
  - a Claude Code plugin, with the `clara` skill, `/clara:plan`, `/clara:next`,
    `/clara:standup` and `/clara:review`, the MCP server, and a note at the start of each
    session about the ticket you were working on (`clara resume`);
  - `clara setup <agent>` for Claude Code, Codex, Cursor, Gemini CLI, Antigravity, OpenCode
    and Copilot CLI, which writes Clara's server, skill and block where the agent reads
    them, changes nothing else in those files, and stops before a file it cannot change
    safely. Every agent but Claude Code is experimental: set up from its documentation, not
    tested against the real CLI;
  - guards for the door: over MCP, who an agent is comes from what the person or the client
    set, never from the model alone, so an agent cannot approve its own work under another
    name; an agent rewrites only the description of a ticket it holds, never its criteria or
    handoff; a context pack sends the agent to `clara verify` and shows the config's checks
    as information; and the plugin and user-wide settings start Clara from a folder of their
    own, so the repository that is open cannot choose what runs as Clara.
- The board in a browser, `clara serve`:
  - a server on this machine only: it answers its own name alone, takes writes only from
    its own page and only as JSON, stops a body at 1 MiB, and asks every call for a key made
    when it starts, which never travels in a cookie, a query or a program's arguments; every
    operation people use, at `POST /api/ops/<name>` (`docs/REST.md`);
  - the board, the backlog, a ticket, the sprint with its burndown and burnup, the activity,
    the idea, settings, what needs you, and a command palette, in light and dark;
  - live: what the CLI or an agent changes is on the page within a second, a change made on
    the page shows at once and is taken back if the board says no, the Undo on a change's
    notice takes back that change and no other, events pulled from a teammate reach the
    page too, and words being typed survive a change from elsewhere or a send;
  - keyboard first: shortcuts listed under `?`, cards carried between columns by keyboard,
    and a visible focus; on a phone, every control within a finger's reach; a refusal said at
    once to a screen reader; no serious accessibility violation on any view;
  - ticket text treated as hostile: raw HTML is shown as text, links go to the web or mail
    only, images become links, everything is checked again by DOMPurify, and the page runs
    only its own scripts;
  - a first load of 69.6 KB gzipped, with Markdown loaded only when ticket text is shown.
- `npm run e2e`: 41 browser journeys in Chromium against boards made with the CLI and a
  real `clara serve`, and `npm run screenshots` for the pictures in `docs/screenshots/`.
- Running agents on tickets, with Claude Code (experimental, not yet tested against the
  real CLI; every path is tested against a fake agent):
  - `clara start <id>` runs an agent on a ticket in a worktree of its own, on the ticket's
    branch, never in your checkout, with limits on minutes, turns and spend; `clara work`
    runs the ready tickets in waves, with a limit per agent and a daily ceiling on spend;
    `clara runs`, `clara logs [-f]` and `clara stop`, which stops a run from any terminal;
  - permission profiles: `guarded`, the default, lets an agent edit the worktree, run the
    board's checks, read git and commit; every profile refuses pushing, force and history
    rewrites; `open` is refused unless enabled;
  - the approval bridge: in a guarded run, a tool the rules do not decide is put to you, in
    the terminal running the run and in `clara runs`, and the agent waits up to ten minutes
    for `clara allow` or `clara deny`; only a person can answer;
  - the board's checks as each run's gate, and a blocked run resumed with your answer;
  - review: `clara review` shows what was handed in, `clara approve` pushes the branch and
    opens a pull request with `gh` (its body defused, so no one is mentioned and no issue
    closed by ticket text) or merges it locally, and `clara reject` discards the branch
    after a yes; with `review.reviewer` set, another agent gives a second opinion in a
    read-only run;
  - custom agents: any agent with a command line works tickets from a template in its
    profile, such as `command: aider --message {prompt}`. The command is trusted like the
    checks, started without a shell so ticket text is always one argument, and read by its
    commits and its exit code. Clara cannot hold it to a permission profile, so it never
    reviews;
  - adapters for Codex, Gemini CLI, Antigravity CLI, Cursor CLI, OpenCode and Copilot CLI,
    experimental and not tested against their real CLIs: each run is held by the agent's own
    sandbox, mode, policy or rules, given for that run alone, with pushing refused by a rule
    where the agent takes one. The files each agent loads from a repository by itself, such
    as `.cursor/` or `opencode.json`, are shown by `clara trust` and must be trusted before
    it runs, and again before each attempt. Profiles may name an agent by its command
    (`agy`, `cursor-agent`);
  - `clara agents`: the agent programs on this machine, with their version and whether they
    are signed in, and every agent the board names with what would stop it from starting.
    An adapter never run against its real CLI says so here and in `clara start`. `clara start`
    and `clara work` run the same check first, and refuse an agent that is not installed or
    not signed in before making a worktree or a run.
  - with `conductor.on_approve: merge`, `clara work` holds a ticket back until the work it
    depends on is merged into the base branch, not just approved, so an agent never starts
    from a base that lacks it.
- `clara demo`: three scripted agents work a made-up project, Ledger, with Clara's real work
  loop, worktrees, MCP server and merge, in a temporary folder that is removed at the end.
  One agent asks a question, one fails its checks and tries again, and the project's lead
  answers, approves and merges until the checks pass on `main`. The board opens in a browser,
  labelled a simulation on every screen, where you may answer and approve first; nothing of
  yours is changed, no key is needed and no model is called. `--headless` runs it in
  the terminal only, as CI and the packaged-install check do, and `--keep` keeps the folder
  to look around.
- Reading runs and changes through operations: `run.list` and `run.get` give the runs on
  this machine, what each agent did event by event, a page at a time so a run still going can
  be followed, the day's spend and the questions runs wait on; `ticket.changes` gives the
  files and diff a ticket's branch makes since it left the base branch. `clara runs` prints
  from `run.list`. The diff is read with no diff program from git's config.
- Approving through `clara serve` lands the work as `clara approve` does, with the same
  refusals before anything changes; the steps are shared, in `clara/node`'s conductor.
- In the browser, the runs view and the review room (`g u`, `g r`). Runs shows every run on
  this machine with its ticket, how it ended, its time and spend, and the day's spend; a run
  opens with its log, followed while it goes. The review room has the work waiting for
  review, oldest first, and for each its summary, criteria, checks and diff, with approve,
  request changes and reject. "Needs you" lists what agents ask leave to do, with Allow and
  Deny, and links work in review to its room.
- `clara init` proposes the setup commands a fresh worktree needs from the lockfiles it finds
  (`npm ci`, `pnpm install --frozen-lockfile`, `cargo fetch --locked` and the like), asks
  before keeping them, and proposes none where there is no lockfile. Like the checks, they run
  only after `clara trust`.
- In the browser's settings, *Agent runs* (the base branch, what approving does, the limits
  on a run and the setup commands) and *Routing* (the rules in order, moved up, removed and
  added). The page cannot trust a command, and says so; the router command is shown, not
  offered.
- Insights read from the activity log, with no model call (D11, D-118): `clara stats` gives
  what was done, its points and pace, cycle time, lead time and time in review and blocked
  as median, 85% and 95%, the flow of tickets through each status by day, and the velocity
  of closed sprints; `clara forecast` runs a seeded Monte Carlo over recent daily throughput
  for the active sprint, a `--sprint`, or any query such as `epic:GEN-4`, and gives the dates
  it is 50%, 80% and 95% likely to be done by and the chance of finishing by the sprint's
  end, the same dates for the same log, seed and day; `clara scorecard` scores each agent
  and model by work finished, first-pass approval, time, runs and spend, and `--export`
  writes each hand-in as a line of JSON for a model router to learn from.
- Playbooks and decisions (D10, D-119): short notes in `.clara/playbooks` and
  `.clara/docs/decisions`. An agent proposes one with `clara_knowledge_propose`, and it stays
  a draft until a person accepts it with `clara docs accept`; `clara docs list`, `show`,
  `propose` and `reject` do the rest. A note written by hand with no front matter counts as
  accepted. A context pack now carries the accepted notes that bear on its ticket (it names
  the ticket, its epic or a dependency, shares a label, or covers a file the work touched),
  with why each is there, at most five; the project's `docs/conventions.md`; and the files
  each finished dependency changed, which a hand-in now records from the checkout.
- `clara board --at <when>`: the board as it stood at a past moment, replayed from the log,
  each ticket with the status, title, assignee and points it had then. The same reading is
  `board.at` over REST and the SDK.
- Planning (D10, D-120): `clara plan` starts an agent, read-only, with the idea, the board
  and the accepted notes, and asks it for a plan of epics, stories with acceptance criteria,
  sizes, labels and dependencies, suggested sprints, risks and open questions. The plan is
  kept on this machine; `clara plan show` prints it as a tree with anything that stops it,
  `clara plan edit` changes or leaves out any item, and `clara plan apply` puts it on the
  board as one change, which one `clara undo` takes back. `clara plan --update` compares the
  idea with the board and proposes additions, changes and the tickets now obsolete. A plan
  run counts toward the daily spend ceiling, and its agent can propose a plan but change
  nothing. In an agent's own session the plan skill proposes through `clara_plan_propose`,
  the eighteenth MCP tool. `clara idea` prints the idea, and `--from` saves a file as it.
- The plan beside the idea in the browser (D7, D-121): the plan as an outline of epics and
  their stories, each kept or left out with its box and changed with Edit, with the changes,
  the tickets no longer needed, the suggested sprints, the risks and the open questions. What
  stops the plan is listed above it; Apply puts it on the board with an Undo, and Discard asks
  first. A plan proposed in a terminal shows without a reload.
- The insights page in the browser (D7, D-122), `g` then `n`: one window of 14, 28 or 90
  days for the whole page, kept in the link; what was done and how long it took; done each
  week as bars, in points or tickets; the tickets in each state as stacked columns; sprint
  velocity; the forecast as the dates by which it is 50, 80 and 95% likely, with the chance
  of finishing by the sprint's end; and each agent and model's scorecard. Each chart is read
  with the pointer or the arrow keys, and its numbers open as a table.
- The graph in the browser (D7, D-124), `g` then `g`: a sprint's or an epic's tickets in the
  order they can be done, each right of what it waits for, by a layered layout written by
  hand. Each ticket says its state and what it waits for in words, the arrow keys follow the
  lines, and a ticket opens over the graph. While agents work it is the flight deck: a
  ticket being worked wears its agent's colour with the run's time and spend, and the line
  above adds up the work done, the spend and the day it is 80% likely done by.
- `clara docs pages` and `clara docs page <name>` (D-125): the conventions, specs, retros and
  other pages people keep in `.clara/docs`, each by its first heading, over REST and the SDK
  as `knowledge.pages` and `knowledge.page`. A page or note written by hand is printed
  without its title twice.
- The docs view (`g d`, D-126): the drafts agents proposed, longest waiting first, accepted
  or rejected from the page with Undo, a rejection's reason kept in the activity log; the
  accepted playbooks and decisions; and the pages in `.clara/docs`. Each note says which work
  it reaches, and the doc read is in the address, as `#/docs?doc=page/conventions`.
- Replay in the activity view (D-127): a scrubber that shows the board at any moment the feed
  holds, one change at a time, with Earlier, Later and a Play that pauses. What was done at the
  moment is listed and the tickets it touched are marked. The moment is in the address, as
  `#/activity?at=2026-11-12T15:04:09Z`, so a past board can be linked.
- `clara demo` plans Ledger's first release as a sprint from the day it runs (D-128), so in a
  browser the dependency graph shows the release and lights up as the agents' work lands.
- `clara sync` (D12, D-129): the board follows the repository. Commits and branches that name
  a ticket are linked to it and shown on its timeline; a commit saying `closes APP-12`,
  `fixes APP-12` or `resolves APP-12` moves the ticket to done when it lands on the base
  branch, credited to who merged it. Sync pulls by fast-forward only, commits `.clara` alone
  with a message that says what changed, and pushes with `--push`.
- `clara hooks install` and `hooks remove` (D-130): git runs `clara sync` quietly after each
  commit and merge, without ever stopping git or touching another tool's hooks.
- `clara badge` (D-131): the sprint's progress as an SVG for a README, such as
  `Sign-in week | 3 of 5 points`.
- `clara export --static --out site` (D-132): the board as a read-only website for GitHub Pages
  or any static host. It is Clara's own web app reading a snapshot written into its page, with
  the board, backlog, sprint, graph, activity, docs and insights, filters, ticket timelines and
  replay, no network access and a content security policy of its own.
- Clara's GitHub Action (D12, D-133), a composite action in `action/` that runs
  `clara github action <mode>`, in five modes:
  - `validate` checks a pull request with the doctor and keeps one comment on it saying which
    tickets it closes;
  - `sync` runs `clara sync --push` on the base branch, never starting itself again, and syncs
    again when someone pushed first;
  - `work` runs the agents whose profile says `runtime: actions`, opens a pull request for each
    ticket they hand in, and keeps the GitHub token from them;
  - `publish` writes the static board and the badge for GitHub Pages;
  - `digest` posts the standup or the sprint's summary to a Slack, Discord or other webhook.
- `clara github setup [workflows...]` (D-134) writes the workflows for those modes into
  `.github/workflows/`, `validate` and `sync` by default, each running this very version of
  Clara from npm, with every action pinned to a commit, a timeout, least permissions and a
  concurrency group. It never writes over a workflow someone changed without `--force`.
- Clara keeps its own board with its own Action: pull requests are checked by `validate`, and
  `sync` and the Pages board are started by hand.
- GitHub storage (D13), `gitHubStorage` in the library: the board read and written through
  GitHub's API, one commit per change, run again on top when the branch moved first.
- The hosted board (D13, D-138, `docs/HOSTED.md`): sign-in with GitHub, where each person's own
  token does every read and write and lives only in a sealed cookie; an optional read-only
  public board; MCP over HTTP at `/api/mcp` with a fine-grained token; a Vercel deploy from
  `vercel.json` and `api/index.mjs` (D-139).
- Workspaces (D13, D-141): the boards of many repositories in one folder, which can be a git
  repository of its own. `clara init --workspace <folder>` makes a project there, or joins
  one, and links the repository to it with a committed `.clara.json`. `clara workspace` and
  the web app's Home view (`h`) show every project: what is in progress, what is blocked and
  what needs you. `clara sync` and `clara export` commit in the workspace's repository.
- Routines (D14, D-143): tickets made on a schedule (`daily`, `weekly:mon`, `monthly:1`), one
  per occurrence however often or from wherever they run: `clara routine list` and
  `routine run`, `clara work` as it starts, and the Action's `routines` mode. Settings shows
  them. A ticket made from something else says where it came from in `origin` (D-142).
- Automations (D-144): `epic_auto_done`, `flag_stale` and `sprint_digest` switch off what Clara
  does unasked.
- Importers (D-145): `clara import jira|linear|github|trello|beads|backlog-md|vibe-kanban
  <path>` previews what an export would make and makes it with `--apply`, keeping statuses,
  parents and dependencies, never twice. `clara init` offers a Beads or Backlog.md board it
  finds in the repository.
- Templates (D-146): ticket templates in `.clara/templates` (`clara add --template`,
  `clara templates`, the web new-ticket dialog) and `clara init --template web`, `library`,
  `cli` or `hackathon`.
- Notifications (D-147): a board's webhooks post to Slack, Discord, Telegram or any JSON
  endpoint on the events it names, once trusted with `clara trust`, and `clara notify test`
  checks them. The served page can show browser notifications while its tab is hidden.
- `clara ask` answers questions about the project read-only; `clara do` creates and starts a
  ticket; `clara split` and `clara estimate` propose stories and sizes, with reasons, as plans
  to review and apply (D-148).
- `clara board --watch` and `clara top`, live views of the board and of the agent runs on this
  machine (D-149).
- Attachments (D-150): images pasted or dropped into a ticket, or attached with `clara attach`,
  are saved under `attachments/<ticket>/` and shown in its text.
- `clara scan [paths] [--apply]` (D-151): a TODO comment becomes a task and a FIXME a bug, in
  the backlog, never made twice.
- `clara export --format json|csv|md [query] [--archived] [--out file]`.
- The README in full; guides for getting started, concepts, the conductor, review, GitHub
  and the architecture; a FAQ, a docs index, `CONTRIBUTING.md` and a code of conduct
  (Contributor Covenant 2.1).
- A landing page, the docs as HTML and Clara's board, deployed together by `pages.yml`
  (D-153); `npm run demo:record` records the demo as a GIF and an MP4.
- Launch drafts in `docs/LAUNCH-POSTS.md`.
- Releases (D-152) come from release-please pull requests, and each push to main can publish a
  `next` build; both wait for the `CLARA_PUBLISH` repository variable.

### Changed

- The npm package is `clara-ipm` (D-135). It installs the commands `clara` and `clara-ipm`;
  the plugin, `clara setup` and the GitHub workflows start Clara by that name.
- Clara is licensed under Apache-2.0 (D-136), with a `NOTICE` file.

### Fixed

- The Action's `work` mode started its agents in a job holding a token able to push, which any
  process on the runner can read. The agents now run in a job with no token, and a second job
  that runs no agent checks what they left and pushes it (D-137). A push that clashed with
  someone else's lost the run's board changes; the board is now rebased on theirs, or kept on a
  branch of its own for a person to merge.
- In the Action's other modes, git and the hooks it runs inherited the token, and sync gave it
  to its commit as well as its pull and push. Clara now drops the credential variables once it
  has the token.
- A revert of a commit saying `closes APP-12` closed APP-12 again. A revert now closes nothing.
- A ticket's title could close another ticket when its work landed, as "Follow-up that fixes
  APP-3" did. Titles are now defused like descriptions.
- The badge, `clara export --static` and the Action's publish wrote through links in the
  repository, out of it. They now refuse links and write plain files only.
- Clara's git hooks ran for each commit a rebase replayed, and ran `node_modules/.bin/clara`
  even when that came in a commit. They now wait for the rebase, and use only a `clara` that
  git does not track.
- The publish workflow followed any workflow named "Clara sync", including one in a pull
  request or a failed sync. It now follows only a sync that passed on a push or by hand.
- A digest sent to a plain webhook could ping a whole chat with `@channel` or `<!here>` in a
  title. It now pings nobody.
- `clara list` on a board of 1,000 tickets took over its 200 ms limit on a slow runner. Node
  now keeps the code it compiled of Clara under `CLARA_HOME/cache`, once that folder exists
  and never for the demo; commands that only read no longer load Node's crypto module; and
  the rarer commands load their code only when run. About 15% faster from a settled board,
  and about 25% faster on a board's first command (D-123).
- Approving landed whatever the ticket's branch pointed at by then, so work no check or review
  had seen could land under a passing review, and any agent could point another ticket at its
  own branch. Approving now lands exactly the commit handed in, refuses a branch that moved
  since, and an agent names a branch or pull request only on a ticket it holds.
- A guarded agent could write any file the person can write through a git read its rules
  allowed, with `git log --output=<file>` or `git log > <file>`. Claude Code runs now have a
  hook that reads each command as the shell does and refuses both however they are quoted;
  OpenCode, Gemini CLI and Copilot CLI get rules that refuse them.
- In a clone with only `origin/<base>`, a run that committed was taken for one that had not,
  and the reviewer agent was told to read a diff git could not show. Both now use the base the
  worktree started from, and a Copilot CLI reviewer may run that diff exactly.
- A run's checks could go on past the run's time limit, each up to its own `timeout_s`. They
  now stop at the limit, and the ticket is blocked with the reason.
- The reviewer agent could edit files where the person's own Claude Code settings allow
  editing without asking; a read-only run now refuses the editing tools outright.
- A run's checks ran as the person, so `clara` called from code the agent wrote acted as the
  person. They now run as the agent.
- An agent could point its worktree's `.git` file at a git folder of its own whose config names
  a program, such as `core.fsmonitor`, and Clara's next git command there ran it as the
  person. Clara now checks a worktree's git files before it runs git there after an agent;
  when they changed, the run fails, or a person reviews the ticket.
- The board's reviewer agent was started in a run's worktree without the trust checks a run
  makes, so it could load a file there that the work's agent had written, such as `.codex/` or
  `opencode.json`. It now starts only while the board's commands and those files are trusted;
  otherwise a person reviews the ticket.
- `clara serve` answered a missing run, question or plan with a server error (500); it now
  answers 404.
- `clara config routing …` accepted a rule whose `when` did not parse, and `clara work` then
  stopped on it; the rule is now refused when it is saved, naming the rule.
- A link from `clara serve` pasted into a tab that already had the page open kept the old
  key; the page now reloads with the new one.
- The keyboard shortcuts list could not be scrolled with the keyboard once it was taller
  than the window; it now takes the focus.
- `clara export` printed to a terminal skipped the terminal filter, so a control character in
  a ticket's title reached the terminal. Markdown cells now drop C1 controls too.
- A routine occurrence made on a laptop and by the Action at once left two tickets.
  `clara doctor` names the later one, and `--fix` archives it while nobody has started it.
- An imported id too long for a ticket's origin was cut, so importing again did not find it
  and links to it did not resolve; it is now hashed. Imported tickets already in progress get
  a start date.
- The release workflow ran the browser tests without installing the browser.
- The help for `clara github setup` and `clara github action` left out the routines workflow.
