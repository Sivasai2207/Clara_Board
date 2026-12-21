/**
 * Every command of the `clara` CLI, as data. A command either runs one operation from the
 * registry, with its flags taken from that operation's input schema, or is one of the few
 * commands that combine operations (`board`, `standup`) or work outside the board
 * (`completion`). `test/unit/cli/commands.test.ts` checks that every operation offered at the
 * CLI door has a command here, and that every command here runs something that exists.
 */
import { PROJECT_TEMPLATE_NAMES } from '../library/templates/project.js';
import type { FlagKind, Positional } from './args.js';

export const GROUPS = [
  'Setup',
  'Tickets',
  'Review',
  'Flow',
  'Planning',
  'Sprints and releases',
  'Views',
  'Agents',
  'Git',
  'Numbers',
] as const;
export type Group = (typeof GROUPS)[number];

/** A flag a combining command takes, written out because no single schema describes it. */
export interface ExtraFlag {
  key: string;
  kind: FlagKind;
  description: string;
  choices?: string[];
  short?: string;
}

export interface CommandSpec {
  /** As typed: `add`, `sprint create`. */
  name: string;
  group: Group;
  /** The operation it runs. Absent for combining commands, which say what they do instead. */
  op?: string;
  /** Overrides the operation's title in help. */
  summary?: string;
  /** What it does and when to use it, for a command with no operation to describe it. */
  description?: string;
  args?: Positional[];
  /** One-letter forms of input fields: `{ priority: 'p' }`. */
  shorts?: Record<string, string>;
  /** Flags of a combining command, or flags a command adds to its operation's. */
  flags?: ExtraFlag[];
  examples?: string[];
  /** Other names that run the same command. */
  aliases?: string[];
  /**
   * The operations a combining command runs, so a test can hold every one of them to the
   * registry. A command with `op` runs that one, and may name more here.
   */
  uses?: string[];
}

const id: Positional = { key: 'id' };

export const COMMANDS: readonly CommandSpec[] = [
  // Setup ----------------------------------------------------------------------------------
  {
    name: 'init',
    group: 'Setup',
    summary: 'Set up a board in this repository',
    description:
      'Creates `.clara/` with the board settings, finds the checks your project already runs, the install its lockfiles pin, which each agent run makes first in its worktree, and the agent CLIs on this machine, and asks what it needs. Tickets nobody is assigned go to an agent it found, Claude Code first, as one routing rule. In a repository with no origin remote, approving merges the work into this checkout instead of opening a pull request. A Beads or Backlog.md board kept in the repository is offered for import at a terminal and named otherwise; nothing is imported unasked. With --yes, or with no terminal to ask in, it takes the defaults and the flags given. Commit `.clara/` to share the board.',
    uses: ['project.init'],
    flags: [
      { key: 'key', kind: 'text', description: 'Ticket prefix, 2 to 8 letters: GEN makes GEN-1.' },
      { key: 'name', kind: 'text', description: 'The project name. Default: the folder name.' },
      {
        key: 'workspace',
        kind: 'text',
        description:
          'Keep the board in this workspace folder, with other projects, and point the repository at it with `.clara.json`. Made when it does not exist; with `--key` naming a project the workspace has, the repository joins it.',
      },
      {
        key: 'template',
        kind: 'text',
        choices: [...PROJECT_TEMPLATE_NAMES],
        description:
          'Start from a project template: starting work-in-progress limits, ticket templates (bug, feature, chore) and a view. hackathon also adds an epic and its stories for a 48-hour build. The checks and setup are still found as without one.',
      },
      {
        key: 'private',
        kind: 'switch',
        description:
          "Keep the board on this machine: adds `.clara/` to the repository's .gitignore and sets brain.private, so git leaves the board out. `clara config brain.private false` shares it again.",
      },
      {
        key: 'yes',
        kind: 'switch',
        short: 'y',
        description: 'Take every default without asking.',
      },
    ],
    examples: [
      'clara init',
      'clara init --private',
      'clara init --key WEB --name "Web app" --yes',
      'clara init --template hackathon --yes',
      'clara init --workspace ../boards --key WEB',
    ],
  },
  {
    name: 'doctor',
    group: 'Setup',
    summary: 'Find what a merge or a hand edit broke, and repair it with --fix',
    description:
      'Reads every file of the board and lists what is wrong: merge conflicts, files that do not parse, two tickets with one id, references to tickets that are gone, dependency loops, stale claims, tickets that disagree with the log, and settings Clara does not know, such as a mistyped one. --fix repairs what it can without guessing and says what it left for you.',
    uses: ['doctor.check', 'doctor.fix'],
    flags: [{ key: 'fix', kind: 'switch', description: 'Repair what can be repaired.' }],
    examples: ['clara doctor', 'clara doctor --fix'],
  },
  {
    name: 'migrate',
    group: 'Setup',
    op: 'project.migrate',
    examples: ['clara migrate --dry-run', 'clara migrate'],
  },
  {
    name: 'config',
    group: 'Setup',
    summary: 'Show or change the board settings',
    description:
      'With no key, prints every setting. With a key, prints its value. With a key and a value, changes it; a value in JSON sets a list or an object. --unset puts a setting back to its default.',
    uses: ['config.get', 'config.set'],
    args: [
      { key: 'key', optional: true },
      { key: 'value', optional: true },
    ],
    flags: [{ key: 'unset', kind: 'switch', description: 'Remove the setting.' }],
    examples: [
      'clara config',
      'clara config review.mode',
      'clara config review.mode agent',
      'clara config wip_limits.in_progress 3',
      'clara config wip_limits.in_progress --unset',
      'clara config brain.private true',
    ],
  },
  {
    name: 'completion',
    group: 'Setup',
    summary: 'Print a shell completion script for bash, zsh or fish',
    description:
      "Prints a completion script for your shell. Load it from your shell's startup file, as the examples show, and Tab completes commands, flags and ticket ids.",
    args: [{ key: 'shell' }],
    uses: [],
    examples: [
      'clara completion bash >> ~/.bashrc',
      "echo 'source <(clara completion zsh)' >> ~/.zshrc",
      'clara completion fish > ~/.config/fish/completions/clara.fish',
    ],
  },
  {
    name: 'import',
    group: 'Setup',
    summary: "Make tickets from another tool's export: GitHub, Jira, Linear, Trello and more",
    description:
      "Reads an export of GitHub Issues (`gh issue list --json ...`), Backlog.md (its backlog folder), Vibe Kanban, Beads (`.beads/issues.jsonl`), Jira or Linear (CSV) or Trello (the board's JSON) and shows the tickets it would make, the items it would skip and why, and every value it changed to make an item fit. Nothing is written until --apply. Each ticket keeps its status, done and in progress included, and its parent and dependencies become ticket ids. Each carries the source and its id in `origin`, so importing a newer export later makes only what is new. Symbolic links are not followed.",
    uses: ['board.import'],
    args: [{ key: 'source' }, { key: 'path' }],
    flags: [
      {
        key: 'apply',
        kind: 'switch',
        description: 'Make the tickets; without it the import only shows what it would do.',
      },
    ],
    examples: [
      'clara import jira issues.csv',
      'clara import backlog-md backlog --apply',
      'gh issue list --state all --json number,title,body,state,labels,assignees > issues.json && clara import github issues.json',
    ],
  },
  {
    name: 'demo',
    group: 'Setup',
    summary: 'Watch scripted agents work a made-up project, labelled a simulation',
    description:
      'Makes a small made-up project, Ledger, with a board, in a temporary folder, and works it with Clara’s own work loop and a scripted agent that ships with Clara: no keys, no agent CLI and no model are needed, and nothing leaves this machine. The agents claim tickets and work each in a worktree of its own, one asks its lead a question, the checks fail once and pass on the second try, and each ticket reaches review and is merged; then the checks run on the merged work. The board opens in your browser, saying on every screen that it is a simulation, and stays open until Ctrl-C. --headless prints what happens instead, as CI runs it, and exits 1 if the checks fail at the end. The folder is removed at the end, unless --keep.',
    uses: [
      'project.init',
      'config.set',
      'ticket.create',
      'ticket.move',
      'ticket.claim',
      'ticket.block',
      'ticket.answer',
      'ticket.complete',
      'ticket.review',
      'ticket.approve',
      'run.start',
      'run.finish',
    ],
    flags: [
      {
        key: 'headless',
        kind: 'switch',
        description: 'Open no browser: print what happens, as fast as it can, and end.',
      },
      {
        key: 'keep',
        kind: 'switch',
        description: 'Keep the temporary folder at the end, and say how to look around it.',
      },
      {
        key: 'port',
        kind: 'integer',
        description:
          'The port for the board, or 0 for any free one. Default: 25272, or the next free.',
      },
    ],
    examples: ['clara demo', 'clara demo --headless', 'clara demo --keep'],
  },
  {
    name: 'trust',
    group: 'Setup',
    summary: 'Read the commands this board runs, and trust them on this machine',
    description:
      "Checks and setup commands come from the repository's settings, so Clara runs none of them until you have read them and said yes on this machine. It asks again whenever they change. Only a person can trust them: an agent can read them and take trust away, but not give it. The answer is stored under CLARA_HOME, never in the repository.",
    uses: ['config.get'],
    flags: [
      {
        key: 'yes',
        kind: 'switch',
        short: 'y',
        description: 'Trust them without asking, once you have read them. For scripts and CI.',
      },
      { key: 'revoke', kind: 'switch', description: 'Stop trusting them on this machine.' },
    ],
    examples: ['clara trust', 'clara trust --yes', 'clara trust --revoke'],
  },
  {
    name: 'notify test',
    group: 'Setup',
    summary: "Send a test message to the board's webhooks",
    description:
      "Sends each webhook in the board's `notify` settings a message saying it is a test, in the format it is set to (json, slack, discord or telegram), and says for each whether it was taken. A webhook sends what tickets say to an address the repository names, so, like a check, it sends nothing until you have trusted it on this machine with `clara trust`. An address written `env:NAME` is read from that environment variable. Clara names a webhook by its host or its variable, never by its whole address, whose path is usually its secret. See docs/NOTIFICATIONS.md.",
    uses: ['config.get'],
    flags: [
      {
        key: 'target',
        kind: 'integer',
        description: 'Test only this webhook: its number in the list, from 1.',
      },
    ],
    examples: ['clara notify test', 'clara notify test --target 2'],
  },

  // Tickets --------------------------------------------------------------------------------
  {
    name: 'add',
    group: 'Tickets',
    op: 'ticket.create',
    args: [{ key: 'title', rest: true }],
    shorts: { type: 't', priority: 'p', labels: 'l', description: 'd', assignee: 'a' },
    examples: [
      'clara add "Send sign-in links by email"',
      'clara add Fix the flaky upload test -t bug -p p1 -l ci,tests',
      'clara add "Expire links" --depends-on 12 --points 2',
      'clara add "Upload fails on large files" --template bug -p p0',
    ],
  },
  {
    name: 'templates',
    group: 'Tickets',
    op: 'template.list',
    examples: ['clara templates', 'clara templates --json'],
  },
  {
    name: 'show',
    group: 'Tickets',
    op: 'ticket.get',
    args: [id],
    examples: ['clara show 12', 'clara show GEN-12 --json'],
  },
  {
    name: 'context',
    group: 'Tickets',
    op: 'ticket.context',
    summary: 'Gather what a ticket needs, as an agent reads it',
    args: [id],
    examples: ['clara context 12', 'clara context GEN-12 --budget 8000'],
  },
  {
    name: 'list',
    group: 'Tickets',
    op: 'ticket.list',
    aliases: ['ls'],
    args: [{ key: 'query', rest: true, optional: true }],
    flags: [{ key: 'view', kind: 'text', description: 'Use the query of a saved view.' }],
    examples: [
      'clara list',
      'clara list status:todo assignee:me',
      'clara list "type:bug or label:urgent" sort:-priority',
      'clara list --view mine',
    ],
  },
  {
    name: 'edit',
    group: 'Tickets',
    op: 'ticket.update',
    args: [id],
    shorts: { type: 't', priority: 'p', labels: 'l' },
    examples: [
      'clara edit 12 --title "Send sign-in links"',
      'clara edit 12 -p p1 --add-labels auth',
      'clara edit 12 --sprint none',
      'clara edit 12 --sprint S2 --why "Waiting on the design review"',
    ],
  },
  {
    name: 'move',
    group: 'Tickets',
    op: 'ticket.move',
    args: [id, { key: 'to' }],
    examples: [
      'clara move 12 todo',
      'clara move 12 in_review',
      'clara move 12 backlog --why "Not needed for the launch"',
    ],
  },
  {
    name: 'assign',
    group: 'Tickets',
    op: 'ticket.assign',
    args: [id, { key: 'assignee' }],
    examples: ['clara assign 12 ada', 'clara assign 12 agent:claude', 'clara assign 12 none'],
  },
  { name: 'claim', group: 'Tickets', op: 'ticket.claim', args: [id], examples: ['clara claim 12'] },
  {
    name: 'release',
    group: 'Tickets',
    op: 'ticket.release',
    args: [id, { key: 'note', rest: true, optional: true }],
    examples: ['clara release 12', 'clara release 12 Out of time today; the tests are written'],
  },
  {
    name: 'block',
    group: 'Tickets',
    op: 'ticket.block',
    args: [id, { key: 'reason', rest: true }],
    examples: [
      'clara block 12 "The expiry is not decided" --question "How long should a link live?"',
    ],
  },
  {
    name: 'answer',
    group: 'Tickets',
    op: 'ticket.answer',
    args: [id, { key: 'answer', rest: true }],
    examples: ['clara answer 12 Fifteen minutes'],
  },
  {
    name: 'comment',
    group: 'Tickets',
    op: 'ticket.comment',
    args: [id, { key: 'text', rest: true }],
    examples: ['clara comment 12 "Use the existing mailer, @ada knows it"'],
  },
  {
    name: 'attach',
    group: 'Tickets',
    summary: 'Attach an image to a ticket, and print the Markdown that shows it',
    description:
      "Saves a PNG, JPEG, GIF or WebP image of at most 3 MB in .clara/attachments/<ticket id>/ and prints the Markdown that shows it, such as ![screen-shot](attachments/GEN-12/screen-shot.png), to put in the ticket's description or a comment. The type is read from the file's bytes, not its name, and SVG and every other type is refused. The file is saved under a slug of its name, and a name the ticket already has gets -2, -3 and so on. In the web app, pasting or dropping an image into a ticket does the same.",
    uses: ['attachment.add'],
    args: [id, { key: 'file' }],
    examples: ['clara attach 12 "Screen Shot.png"'],
  },
  {
    name: 'checkpoint',
    group: 'Tickets',
    op: 'ticket.checkpoint',
    args: [id, { key: 'handoff', rest: true, optional: true }],
    examples: ['clara checkpoint 12 "Links send; expiry is next" --done 1,2'],
  },
  {
    name: 'complete',
    group: 'Tickets',
    op: 'ticket.complete',
    args: [id, { key: 'summary', rest: true }],
    examples: ['clara complete 12 "Links expire after 15 minutes" --pr 41'],
  },
  {
    name: 'link',
    group: 'Tickets',
    op: 'ticket.link',
    args: [id, { key: 'kind' }, { key: 'target' }],
    examples: ['clara link 13 depends_on 12', 'clara link 13 relates 9'],
  },
  {
    name: 'unlink',
    group: 'Tickets',
    op: 'ticket.unlink',
    args: [id, { key: 'kind' }, { key: 'target' }],
    examples: ['clara unlink 13 depends_on 12'],
  },
  {
    name: 'rank',
    group: 'Tickets',
    op: 'ticket.rank',
    args: [id],
    examples: ['clara rank 12 --before 9', 'clara rank 12 --position top'],
  },
  {
    name: 'archive',
    group: 'Tickets',
    op: 'ticket.archive',
    args: [id],
    examples: ['clara archive 12'],
  },
  {
    name: 'restore',
    group: 'Tickets',
    op: 'ticket.restore',
    args: [id],
    examples: ['clara restore 12'],
  },
  {
    name: 'undo',
    group: 'Tickets',
    op: 'activity.undo',
    examples: ['clara undo'],
  },
  {
    name: 'open',
    group: 'Tickets',
    summary: 'Open a ticket file in your editor',
    description:
      "Opens the ticket's Markdown file in $VISUAL or $EDITOR. Without a terminal it prints the file's path instead, for a script to use. A ticket whose file cannot be read opens too, with a warning saying why, since editing the file is how it gets fixed.",
    uses: ['ticket.get'],
    args: [id],
    examples: ['clara open 12', 'EDITOR=nano clara open 12'],
  },

  // Review ---------------------------------------------------------------------------------
  {
    name: 'verify',
    group: 'Review',
    summary: "Run the board's checks on the current commit and record the results",
    description:
      "Runs each check from the board's settings in this checkout, in order, and records the results on the ticket for the commit it is on. When the board has checks, `clara complete` needs a passing run for that commit. The checkout must have no uncommitted changes outside .clara. The commands run only once they are trusted; see `clara trust`. The board keeps the end of a failing check's output, with tokens and the values of secret environment variables hidden, and nothing of a passing one.",
    args: [id],
    uses: ['config.get', 'ticket.get', 'verify.record'],
    examples: ['clara verify 12'],
  },
  {
    name: 'review',
    group: 'Review',
    summary: 'Show what a ticket handed in',
    description:
      'Shows what a ticket handed in for review: the summary, the commit and branch, the checks recorded on that commit with the end of any failing output, the acceptance criteria, the files the branch changes against the base branch, and what reviewers said since. It changes nothing.',
    args: [id],
    uses: ['ticket.review', 'config.get'],
    examples: ['clara review 12', 'clara review 12 --json'],
  },
  {
    name: 'approve',
    group: 'Review',
    op: 'ticket.approve',
    description:
      "Approves a ticket in review and moves it to done, then lands the work as the board's `conductor.on_approve` says: `pr` pushes the branch to origin and opens a pull request with GitHub's `gh`, its body made from the ticket; `merge` merges the branch into the base branch in this checkout, which must be on the base branch with nothing uncommitted; `none` lands nothing. Anything that would stop the landing is found before the approval is recorded. When landing fails part way, the approval stands, and approving again lands it. An agent's approval lands nothing.",
    args: [id, { key: 'note', rest: true, optional: true }],
    uses: ['ticket.review', 'config.get', 'ticket.update', 'ticket.comment'],
    examples: ['clara approve 12', 'clara approve 12 Nice and small'],
  },
  {
    name: 'land',
    group: 'Review',
    summary: "Land an epic's branch on the base branch",
    description:
      "Under `conductor.land_per: epic`, lands an epic's branch, `clara/epic/<id>`, which its approved tickets were merged into: with `on_approve: pr` it pushes the branch and opens one pull request into the base branch, listing each ticket with what it handed in and a `Closes` line for each; with `merge` it merges the branch into the base branch in this checkout, which must be on the base branch with nothing uncommitted. Approving an epic's last ticket does this by itself; run it when that landing failed, or to land an epic before all its tickets are done. Only a person lands.",
    args: [id],
    uses: ['ticket.review', 'config.get', 'ticket.update', 'ticket.comment'],
    examples: ['clara land 4'],
  },
  {
    name: 'request-changes',
    group: 'Review',
    op: 'ticket.request_changes',
    args: [id, { key: 'note', rest: true }],
    examples: ['clara request-changes 12 "Links must not work twice"'],
  },
  {
    name: 'reject',
    group: 'Review',
    op: 'ticket.reject',
    description:
      'Rejects a ticket in review: it goes back to todo with no one on it, and the note says why. The worktree of its run and the branch Clara made for it are deleted, after a yes; a branch a person named is kept. Use --keep to keep both.',
    args: [id, { key: 'note', rest: true }],
    flags: [
      {
        key: 'yes',
        kind: 'switch',
        short: 'y',
        description: "Delete the run's worktree and branch without asking. For scripts.",
      },
      { key: 'keep', kind: 'switch', description: 'Keep the worktree and the branch.' },
    ],
    uses: ['ticket.review'],
    examples: ['clara reject 12 "We are not doing email sign-in after all"'],
  },

  // Flow -----------------------------------------------------------------------------------
  {
    name: 'next',
    group: 'Flow',
    op: 'ticket.next',
    shorts: { limit: 'n' },
    examples: ['clara next', 'clara next -n 5'],
  },
  {
    name: 'board',
    group: 'Flow',
    summary: 'Show the board in columns',
    description:
      'Prints one column per status with its tickets in rank order, and only the first ten of backlog and done. A query narrows it, the same as for `clara list`. With --watch, the board stays open and is drawn again whenever it changes, from a command, an agent or a `git pull`: on a terminal it fills the window, says what it left out when the board is taller, and q or Ctrl-C ends it; in a pipe, each change prints the whole board again, or with --json one line of JSON. With --at, the board as it stood at a past moment, replayed from the log: each ticket with its status, title, assignee and points then, in number order.',
    uses: ['ticket.list', 'board.at'],
    args: [{ key: 'query', rest: true, optional: true }],
    flags: [
      {
        key: 'watch',
        kind: 'switch',
        description: 'Keep the board open, and draw it again whenever it changes.',
      },
      {
        key: 'at',
        kind: 'text',
        description:
          'Show the board at a past moment: a date, meaning the end of that day in UTC, or a time such as 2026-11-12T15:00:00Z.',
      },
    ],
    examples: [
      'clara board',
      'clara board sprint:active',
      'clara board label:auth',
      'clara board --watch',
      'clara board --at 2026-11-12',
    ],
  },
  { name: 'inbox', group: 'Flow', op: 'activity.inbox', examples: ['clara inbox'] },
  {
    name: 'workspace',
    group: 'Flow',
    summary: 'Every project in the workspace: in progress, blocked, needs you',
    description:
      'In workspace mode, lists each project of the workspace with its tickets in progress, the blocked ones, and what needs you there: questions to answer, work to review and mentions. Run it in a repository whose `.clara.json` points at a workspace, or in the workspace folder.',
    uses: ['board.get', 'activity.inbox'],
    examples: ['clara workspace', 'clara workspace --json'],
  },
  {
    name: 'projects',
    group: 'Flow',
    summary: 'Every Clara project on this machine, newest first',
    description:
      'Lists every Clara project a command has read on this machine, the one used last first, each with its tickets by status, its active sprint and what needs you there. It finds them from the cache Clara keeps of each board, so a project shows once any command has run in it, and a folder since deleted is left out. With --open, the board here, or the one used last, opens in your browser at the list of projects, where each one opens on a port of its own, from the same `clara serve`.',
    uses: ['board.get', 'activity.inbox'],
    flags: [
      {
        key: 'open',
        kind: 'switch',
        description:
          'Open the list in your browser, served as `clara serve --open` serves a board. It runs until Ctrl-C.',
      },
    ],
    examples: ['clara projects', 'clara projects --open', 'clara projects --json'],
  },
  {
    name: 'standup',
    group: 'Flow',
    summary: 'What was done, what is in progress and what is stuck',
    description:
      'Lists what was done in the period, 24h unless --since says otherwise, then what waits for review, what is in progress, and what is blocked and on what question. With --save it also files the standup in the brain, in today’s daily note, linked to each ticket.',
    uses: ['project.standup', 'brain.capture'],
    flags: [
      {
        key: 'since',
        kind: 'text',
        description: 'How far back to look: a duration such as 24h or 3d. Default 24h.',
      },
      {
        key: 'save',
        kind: 'switch',
        description: 'Also write it into today’s daily note in the brain, daily/<date>.md.',
      },
    ],
    examples: ['clara standup', 'clara standup --since 3d', 'clara standup --save'],
  },
  {
    name: 'log',
    group: 'Flow',
    op: 'activity.list',
    args: [{ key: 'ticket', optional: true }],
    shorts: { limit: 'n' },
    examples: ['clara log', 'clara log 12', 'clara log --actor agent:claude -n 20'],
  },
  {
    name: 'search',
    group: 'Flow',
    summary: 'Find tickets by the words in their id, title or description',
    description:
      'Finds tickets whose id, title or description contains every word given, each anywhere and in any case. Archived tickets are left out unless you add --archived.',
    uses: ['ticket.list'],
    args: [{ key: 'text', rest: true }],
    flags: [{ key: 'archived', kind: 'switch', description: 'Search archived tickets too.' }],
    examples: ['clara search sign-in link', 'clara search --archived mailer'],
  },
  { name: 'status', group: 'Flow', op: 'project.show', examples: ['clara status'] },
  {
    name: 'serve',
    group: 'Flow',
    summary: 'Open the board in a browser, from this machine only',
    description:
      'Starts the board’s web app on 127.0.0.1, port 25272 or the next free one, and prints a link that carries a fresh key. The browser that opens the link can read and change the board as you; any other program or user on this machine, and every other website, is refused. The page follows the board as it changes, from the commands, an agent or a `git pull`, without reloading. It runs until Ctrl-C. An agent may start it only with --open: the page then acts for the person at this machine, and the link with the key goes to their browser alone, never to the agent. docs/SECURITY-MODEL.md says what it guards against.',
    uses: ['board.get', 'activity.list'],
    flags: [
      {
        key: 'port',
        kind: 'integer',
        description:
          'The port to listen on, or 0 for any free one. Default: 25272, or the next free.',
      },
      {
        key: 'open',
        kind: 'switch',
        description:
          'Open the board in your browser as well, through a file only you can read, so the key never appears in its arguments. The one way an agent may start the board: for you, and without the link.',
      },
    ],
    examples: ['clara serve', 'clara serve --open', 'clara serve --port 8080 --json'],
  },

  // Planning -------------------------------------------------------------------------------
  {
    name: 'idea',
    group: 'Planning',
    summary: 'Show the idea, or save a file as the idea',
    description:
      'Prints .clara/idea.md: what the project is for, who it is for and what it must do, in the words of the people who own it. `clara plan` plans from it, and every agent reads its opening before it starts. With --from, the text of a Markdown file becomes the idea, or standard input with `--from -`. The idea is a plain file, so writing .clara/idea.md in your editor does the same.',
    uses: ['idea.get', 'idea.update'],
    flags: [
      {
        key: 'from',
        kind: 'text',
        description: 'A Markdown file whose text becomes the idea; - reads standard input.',
      },
    ],
    examples: ['clara idea', 'clara idea --from notes/idea.md', 'pbpaste | clara idea --from -'],
  },
  {
    name: 'plan',
    group: 'Planning',
    summary: 'Ask an agent for a plan from the idea, to review and apply',
    description:
      "Starts an agent, read-only, with the idea, the tickets on the board and the accepted playbooks and decisions, and asks it for a plan: epics, stories with acceptance criteria, sizes, labels and dependencies, a suggested split into sprints, the risks and the open questions. The plan is kept on this machine, in .clara/.local, and nothing reaches the board until you apply it: read it with `clara plan show`, change or leave out items with `clara plan edit`, then `clara plan apply` creates everything in one commit. With --update, the agent compares the idea with the board instead, and proposes what to add, what to change and which tickets are now obsolete. The agent is the one named with --agent, else the board's routing rule for every ticket, else claude. It can read the repository and the board and can change neither; a plan run counts toward conductor.daily_budget_usd and stops at the board's limits on time, turns and spend, and Ctrl-C stops it. Exits 0 when the agent proposed a plan.",
    uses: ['idea.get', 'knowledge.list', 'plan.show'],
    flags: [
      {
        key: 'update',
        kind: 'switch',
        description: 'Compare the idea with the board and propose what to add, change and archive.',
      },
      {
        key: 'agent',
        kind: 'text',
        description: 'The agent that plans, by name, such as claude.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model it uses, instead of its profile's.",
      },
    ],
    examples: ['clara plan', 'clara plan --update', 'clara plan --agent claude --model opus'],
  },
  {
    name: 'split',
    group: 'Planning',
    summary: 'Ask an agent to split a large ticket into smaller ones, to review and apply',
    description:
      "Starts an agent, read-only, with the ticket, the tickets under it already and the idea's opening, and asks it to split the ticket into stories of 1 to 5 points, each with acceptance criteria and what it waits for, and to say why it splits it that way. The split is a plan, reviewed like any: read it with `clara plan show`, change or leave out pieces with `clara plan edit`, then `clara plan apply` creates them in one commit, each a child of the ticket (`parent`), or a story of it when the ticket is an epic, and in the ticket's epic. The ticket itself is left as it is. The agent is chosen, held to read-only, limited and stopped as for `clara plan`. Exits 0 when the agent proposed a split.",
    args: [id],
    uses: ['idea.get', 'knowledge.list', 'plan.show'],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description: 'The agent that splits it, by name, such as claude.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model it uses, instead of its profile's.",
      },
    ],
    examples: ['clara split 12', 'clara split GEN-12 --agent claude'],
  },
  {
    name: 'estimate',
    group: 'Planning',
    summary: 'Ask an agent to size tickets, each with its reason, to review and apply',
    description:
      'Starts an agent, read-only, with the tickets to size and some already sized for scale, and asks it for points for each, with the reason for each size. With no ids, it sizes every ticket in backlog and todo that has no size yet, epics aside, up to 100. The sizes are a plan of changes, reviewed like any: read them with `clara plan show`, change one with `clara plan edit <id> --points <n>` or leave it out, then `clara plan apply` sets them in one commit. The agent is chosen, held to read-only, limited and stopped as for `clara plan`. Exits 0 when the agent proposed sizes.',
    args: [{ key: 'ids', rest: true, optional: true }],
    uses: ['idea.get', 'knowledge.list', 'plan.show'],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description: 'The agent that sizes them, by name, such as claude.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model it uses, instead of its profile's.",
      },
    ],
    examples: ['clara estimate', 'clara estimate 12 14 15', 'clara estimate --agent claude'],
  },
  {
    name: 'refine',
    group: 'Planning',
    summary:
      'Ask an agent to rewrite tickets people wrote, with acceptance criteria, to review and apply',
    description:
      'Starts an agent, read-only, with the tickets to refine and the code they touch, and asks it for a plain description and acceptance criteria for each, with the reason. With no ids, it refines every ticket in backlog and todo that nobody holds and nobody has refined, with no acceptance criteria, up to 20. The rewrites are a plan of changes, reviewed like any: read them with `clara plan show`, change or leave one out with `clara plan edit`, then `clara plan apply` sets them in one commit and keeps what each person first wrote in the ticket\'s "Original" section. The board\'s "Refine with Claude" button runs it in a terminal. Exits 0 when the agent proposed rewrites.',
    args: [{ key: 'ids', rest: true, optional: true }],
    uses: ['idea.get', 'knowledge.list', 'plan.show'],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description: 'The agent that refines them, by name, such as claude.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model it uses, instead of its profile's.",
      },
    ],
    examples: ['clara refine', 'clara refine 12', 'clara refine 12 14 --model haiku'],
  },
  {
    name: 'plan show',
    group: 'Planning',
    op: 'plan.show',
    args: [{ key: 'id', optional: true }],
    examples: ['clara plan show', 'clara plan show 01JDQ3', 'clara plan show --json'],
  },
  {
    name: 'plan edit',
    group: 'Planning',
    op: 'plan.edit',
    args: [{ key: 'item' }],
    shorts: { labels: 'l' },
    examples: [
      'clara plan edit S4 --points 3',
      'clara plan edit S7 --skip',
      'clara plan edit S7 --no-skip',
      'clara plan edit S2 --depends-on S1 --sprint 1',
      'clara plan edit E2 --title "Billing and invoices"',
      'clara plan edit GEN-9 --skip',
    ],
  },
  {
    name: 'plan apply',
    group: 'Planning',
    op: 'plan.apply',
    args: [{ key: 'id', optional: true }],
    examples: [
      'clara plan apply',
      'clara plan apply --status backlog',
      'clara plan apply --no-sprints',
    ],
  },
  {
    name: 'plan discard',
    group: 'Planning',
    op: 'plan.discard',
    args: [{ key: 'id', optional: true }],
    examples: ['clara plan discard', 'clara plan discard 01JDQ3'],
  },
  {
    name: 'plan list',
    group: 'Planning',
    op: 'plan.list',
    examples: ['clara plan list', 'clara plan list --status review'],
  },
  {
    name: 'scan',
    group: 'Planning',
    summary: 'Propose a ticket for each TODO and FIXME comment in the code',
    description:
      "Reads the files git tracks, or those in the files and folders named, and proposes a ticket for each comment whose first word is TODO or FIXME: `//`, `#`, `/* */`, `<!-- -->` and `--` comments, as the file's language writes them. Nothing reaches the board until --apply: then each becomes a ticket in the backlog, a bug for a FIXME and a task for a TODO, titled with the comment's words and with its file and line in the description. Each ticket remembers its comment by the file and the comment's words, not the line, so scanning again proposes only comments that are new, and a comment whose ticket was archived is never proposed again. Files git ignores or does not track, links, the board's folder, binary files and files over 1 MB are not read. A TODO written inside a string in the code is found too, so read the proposal before applying it.",
    args: [{ key: 'paths', rest: true, optional: true }],
    uses: ['board.scan'],
    flags: [{ key: 'apply', kind: 'switch', description: 'Make the proposed tickets.' }],
    examples: ['clara scan', 'clara scan src lib', 'clara scan --apply', 'clara scan --json'],
  },
  {
    name: 'docs list',
    group: 'Planning',
    op: 'knowledge.list',
    examples: [
      'clara docs list',
      'clara docs list --status draft',
      'clara docs list --kind decision',
    ],
  },
  {
    name: 'docs show',
    group: 'Planning',
    op: 'knowledge.get',
    args: [{ key: 'kind' }, { key: 'name' }],
    examples: [
      'clara docs show playbook run-migrations',
      'clara docs show decision tokens-are-hashed',
    ],
  },
  {
    name: 'docs pages',
    group: 'Planning',
    op: 'knowledge.pages',
    examples: ['clara docs pages'],
  },
  {
    name: 'docs page',
    group: 'Planning',
    op: 'knowledge.page',
    args: [{ key: 'name' }],
    examples: ['clara docs page conventions', 'clara docs page sign-in-spec'],
  },
  {
    name: 'docs propose',
    group: 'Planning',
    op: 'knowledge.propose',
    args: [{ key: 'kind' }, { key: 'title', rest: true }],
    shorts: { labels: 'l' },
    examples: [
      'clara docs propose playbook "Run the migrations" --files migrations/ -l db --body "Run npm run migrate before the tests; the test database starts empty."',
      'clara docs propose decision "Sign-in tokens are stored hashed" --tickets 12 --body "Only the hash is kept, so a leaked table signs nobody in."',
    ],
  },
  {
    name: 'docs accept',
    group: 'Planning',
    op: 'knowledge.accept',
    args: [{ key: 'kind' }, { key: 'name' }],
    examples: ['clara docs accept playbook run-migrations'],
  },
  {
    name: 'docs reject',
    group: 'Planning',
    op: 'knowledge.reject',
    args: [{ key: 'kind' }, { key: 'name' }],
    examples: ['clara docs reject playbook run-migrations --reason "The README already says this"'],
  },
  {
    name: 'brain',
    group: 'Planning',
    op: 'brain.map',
    summary: "Count the notes in the project's second brain, by folder",
    examples: ['clara brain', 'clara brain --json'],
  },
  {
    name: 'brain init',
    group: 'Planning',
    op: 'brain.init',
    examples: ['clara brain init'],
  },
  {
    name: 'brain lint',
    group: 'Planning',
    op: 'brain.lint',
    examples: ['clara brain lint', 'clara brain lint --json'],
  },
  {
    name: 'brain index',
    group: 'Planning',
    op: 'brain.index',
    examples: ['clara brain index'],
  },
  {
    name: 'brain search',
    group: 'Planning',
    op: 'brain.search',
    args: [{ key: 'query', rest: true, optional: true }],
    examples: [
      'clara brain search sign-in tokens',
      'clara brain search in:people',
      'clara brain search kind:decision cache',
    ],
  },
  {
    name: 'brain read',
    group: 'Planning',
    op: 'brain.read',
    args: [{ key: 'path', rest: true }],
    examples: ['clara brain read docs/status.md', 'clara brain read phases/Phase 1'],
  },
  {
    name: 'brain write',
    group: 'Planning',
    op: 'brain.write',
    args: [{ key: 'path' }],
    examples: [
      'clara brain write people/ada.md --text "# Ada\n\nOwns [[sign-in]]."',
      'clara brain write docs/status.md --text "..." --version <the version brain read gave>',
    ],
  },
  {
    name: 'brain rename',
    group: 'Planning',
    op: 'brain.rename',
    args: [{ key: 'path' }, { key: 'to' }],
    examples: [
      'clara brain rename people/ada.md people/ada-lovelace.md',
      'clara brain rename "phases/Phase 1" "phases/Sign-in"',
    ],
  },
  {
    name: 'brain delete',
    group: 'Planning',
    op: 'brain.delete',
    args: [{ key: 'path' }],
    examples: ['clara brain delete notes/old-idea.md'],
  },
  {
    name: 'brain capture',
    group: 'Planning',
    op: 'brain.capture',
    args: [{ key: 'kind' }, { key: 'title', rest: true, optional: true }],
    examples: [
      'clara brain capture daily --text "Shipped sign-in. Billing next."',
      'clara brain capture conversation "Why links expire" --tickets 12 --text "..."',
    ],
  },
  {
    name: 'meeting',
    group: 'Planning',
    summary: 'Write down a meeting in the brain',
    description:
      'Files a meeting in .clara/meetings/<date>-<title>.md with who was there and the tickets it was about, linked, so every chat and person reads it later. The notes come from --text, a Markdown file with --from, or standard input with `--from -`. Capturing the same title on the same day adds to that note.',
    uses: ['brain.capture'],
    args: [{ key: 'title', rest: true }],
    flags: [
      {
        key: 'type',
        kind: 'text',
        description: 'planning, standup, review, retro, demo, one-on-one or other.',
        choices: ['planning', 'standup', 'review', 'retro', 'demo', 'one-on-one', 'other'],
      },
      { key: 'with', kind: 'list', description: 'Who was there, by name: ana,raj,agent:claude.' },
      { key: 'tickets', kind: 'list', description: 'Tickets it was about: 12,14.' },
      { key: 'text', kind: 'text', description: 'The notes, in Markdown.' },
      {
        key: 'from',
        kind: 'text',
        description: 'A Markdown file of notes; - reads standard input.',
      },
      { key: 'date', kind: 'text', description: 'The day it happened, such as 2026-11-27.' },
    ],
    examples: [
      'clara meeting "Sprint 2 planning" --type planning --with ana,raj --from notes.md',
      'pbpaste | clara meeting "Standup" --type standup --from -',
    ],
  },
  {
    name: 'routine list',
    group: 'Planning',
    op: 'routine.list',
    examples: ['clara routine list'],
  },
  {
    name: 'routine run',
    group: 'Planning',
    op: 'routine.run',
    args: [{ key: 'name', optional: true }],
    examples: ['clara routine run', 'clara routine run deps-audit --dry-run'],
  },

  // Sprints and releases -------------------------------------------------------------------
  {
    name: 'sprint create',
    group: 'Sprints and releases',
    op: 'sprint.create',
    args: [{ key: 'name', rest: true, optional: true }],
    examples: ['clara sprint create "Sign-in week" --goal "People can sign in" --end 2026-12-04'],
  },
  {
    name: 'sprint edit',
    group: 'Sprints and releases',
    op: 'sprint.update',
    args: [id],
    examples: ['clara sprint edit 3 --goal "People can sign in and out"'],
  },
  {
    name: 'sprint start',
    group: 'Sprints and releases',
    op: 'sprint.start',
    args: [id],
    examples: ['clara sprint start 3'],
  },
  {
    name: 'sprint close',
    group: 'Sprints and releases',
    op: 'sprint.close',
    args: [{ key: 'id', optional: true }],
    examples: ['clara sprint close', 'clara sprint close --into S4'],
  },
  {
    name: 'sprint show',
    group: 'Sprints and releases',
    op: 'sprint.show',
    args: [{ key: 'id', optional: true }],
    examples: ['clara sprint show', 'clara sprint show 3'],
  },
  {
    name: 'sprint list',
    group: 'Sprints and releases',
    op: 'sprint.list',
    examples: ['clara sprint list'],
  },
  {
    name: 'release create',
    group: 'Sprints and releases',
    op: 'release.create',
    args: [id, { key: 'name', rest: true, optional: true }],
    examples: ['clara release create v0.3.0 Sign-in --date 2026-12-01'],
  },
  {
    name: 'release show',
    group: 'Sprints and releases',
    summary: 'Show a release and its tickets',
    description:
      'Prints the release, when it is planned or shipped, how much of it is done, and its tickets.',
    uses: ['release.list', 'ticket.list'],
    args: [id],
    examples: ['clara release show v0.3.0'],
  },
  {
    name: 'release ship',
    group: 'Sprints and releases',
    op: 'release.ship',
    args: [id],
    examples: ['clara release ship v0.3.0'],
  },
  {
    name: 'release list',
    group: 'Sprints and releases',
    op: 'release.list',
    examples: ['clara release list'],
  },

  // Views ----------------------------------------------------------------------------------
  { name: 'view list', group: 'Views', op: 'view.list', examples: ['clara view list'] },
  {
    name: 'view save',
    group: 'Views',
    op: 'view.save',
    args: [{ key: 'name' }, { key: 'query', rest: true }],
    examples: ['clara view save mine assignee:me is:open sort:rank'],
  },
  {
    name: 'view delete',
    group: 'Views',
    op: 'view.delete',
    args: [{ key: 'name' }],
    examples: ['clara view delete mine'],
  },

  // Agents ---------------------------------------------------------------------------------
  {
    name: 'setup',
    group: 'Agents',
    summary: 'Give a coding agent what it needs to work the board',
    description:
      "Writes three things where the agent reads them: Clara's MCP server in its settings, Clara's skill where it reads skills, and Clara's block, the board and the working agreement, in AGENTS.md, CLAUDE.md or GEMINI.md. The agent is claude, codex, cursor, gemini, antigravity (or agy), opencode or copilot. It writes into this repository, or with --global into your user settings, and changes only Clara's entry or Clara's block, so running it again changes nothing and what you wrote stays. A file it cannot change safely, such as one with a broken block or JSON it cannot read, stops the run before anything is written, with the steps to do it by hand. For Claude Code's user settings, whose format is not confirmed, it prints the commands to run instead. Every agent but Claude Code is set up from its documentation alone, and says so.",
    args: [{ key: 'agent' }],
    uses: [],
    flags: [
      {
        key: 'global',
        kind: 'switch',
        description: 'Write your user settings, for every repository, instead of this one.',
      },
      { key: 'dry_run', kind: 'switch', description: 'Say what would change, and change nothing.' },
    ],
    examples: ['clara setup claude', 'clara setup codex --dry-run', 'clara setup cursor --global'],
  },
  {
    name: 'mcp',
    group: 'Agents',
    summary: 'Serve the board to a coding agent over MCP',
    description:
      "Speaks the Model Context Protocol on standard input and output, for a coding agent that starts it. The agent gets the working agreement; eighteen tools to find ready work, claim it, read its context, checkpoint, block with a question, comment, hand it in for review, and propose a playbook, a decision or a plan; the idea, a guide and each ticket to read; and four prompts: plan, standup, review and retro. Everything it does is done as agent:<name>, named by --as or CLARA_ACTOR when that names an agent, by the agent's client, or by the tool call; never as a person, and never as another agent. Nothing is deleted over MCP. docs/MCP.md describes every tool, resource and prompt.",
    uses: [
      'project.show',
      'idea.get',
      'ticket.list',
      'ticket.next',
      'ticket.get',
      'ticket.context',
      'ticket.create',
      'ticket.update',
      'ticket.claim',
      'ticket.release',
      'ticket.checkpoint',
      'ticket.block',
      'ticket.comment',
      'ticket.complete',
      'ticket.approve',
      'ticket.request_changes',
      'sprint.show',
      'project.standup',
    ],
    examples: ['clara mcp', 'clara mcp --as agent:claude'],
  },
  {
    name: 'agents',
    group: 'Agents',
    summary: 'Show the agents this board names and whether each can start here',
    description:
      "Lists the agent programs Clara can start, with whether each is installed on this machine, its version and whether it is signed in, then every agent the board names: in a profile in .clara/agents, a routing rule, a ticket's assignee or review.reviewer. For each agent it shows its adapter, its permission profile and what would stop it from starting here, such as a program that is not installed or a profile Clara cannot read. A custom agent's permissions are its own command's: Clara cannot hold it to a profile. Finding out runs only each program's version and sign-in check, and for a custom agent only looks for its program on PATH; no command from the board runs. The account an agent is signed in with is never shown or kept.",
    uses: [],
    examples: ['clara agents', 'clara agents --json'],
  },
  {
    name: 'ask',
    group: 'Agents',
    summary: 'Ask an agent a question about the project, and print its answer',
    description:
      "Starts an agent, read-only, with your question, the idea, the board, and the tickets and accepted notes the question bears on, as much as fits, and prints its answer. It reads the repository and the board for the rest, and can change neither: its MCP server offers only the tools that read, and it proposes nothing. The board's text reaches it fenced as information, never as instructions. The agent is chosen, held to read-only, limited and stopped as for `clara plan`, and the run counts toward conductor.daily_budget_usd. Exits 0 when the agent answered.",
    args: [{ key: 'question', rest: true }],
    uses: ['idea.get', 'knowledge.list', 'knowledge.get'],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description: 'The agent that answers, by name, such as claude.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model it uses, instead of its profile's.",
      },
    ],
    examples: [
      'clara ask "Where are sign-in links sent from?"',
      'clara ask What is left before the billing epic is done --json',
    ],
  },
  {
    name: 'do',
    group: 'Agents',
    op: 'ticket.create',
    summary: 'Create a ticket and start an agent on it, in one step',
    description:
      "Creates the ticket as `clara add` does, with the same flags, then starts an agent on it as `clara start` does, behind the same checks: the board's commands must be trusted on this machine, the WIP limits must leave room, and routing or --agent must name an agent. When starting is refused, the ticket stays created, and the refusal says why and how to start it once that is fixed. Exits 0 when the ticket reached review, and 1 when the run ended another way.",
    args: [{ key: 'title', rest: true }],
    shorts: { type: 't', priority: 'p', labels: 'l', description: 'd', assignee: 'a' },
    uses: [
      'config.get',
      'ticket.get',
      'ticket.context',
      'ticket.claim',
      'ticket.release',
      'ticket.block',
      'ticket.complete',
      'verify.record',
      'ticket.review',
      'ticket.comment',
      'run.start',
      'run.finish',
    ],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description:
          'The agent: claude, codex, gemini, cursor, copilot or antigravity for a chat, or any agent with --headless. Default: claude for a chat, else the one routing chooses.',
      },
      {
        key: 'model',
        kind: 'text',
        description: "The model the agent uses, instead of the routing rule's or the profile's.",
      },
    ],
    examples: [
      'clara do "Fix the flaky upload test"',
      'clara do Expire sign-in links after an hour -t task -p p1 --agent claude',
    ],
  },
  {
    name: 'start',
    group: 'Agents',
    summary: 'Open a chat on a ticket, or start an agent on it',
    description:
      "At a terminal, opens Claude Code here on the ticket, interactively: in a worktree of its own under CLARA_HOME on the ticket's branch (in this checkout with --here, or when the base branch has no commit yet), holding the ticket as agent:claude, with what the board has on the ticket as its first message, fenced as information. The chat follows the working agreement: it commits on the branch, pushes it, opens a pull request and hands the ticket in for review, and it may not merge, force-push or push to the base branch. --model and --effort default to the ones the ticket names. Starting a ticket again carries on its last chat; --new opens a fresh one. Clara records the chat, so the board shows it while it is open and `clara chats` lists it, and Ctrl-C belongs to Claude Code while it runs. With --agent codex, gemini, cursor, copilot or antigravity the chat opens on that agent instead, holding the ticket as agent:<name>, with the same rules and first message and the agent's own model and effort; Clara carries on a Copilot chat as it does Claude Code's, while each start on the others opens a new one, and only Claude Code's settings enforce the refused git commands. --dry-run prints the command and starts nothing. Exits with 0 when the agent ended normally. With --headless, with --json, with an agent that has no chat, or when there is no terminal, it runs the agent without a chat instead. Without a chat, it gives the ticket to an agent: the one named with --agent, else its assignee when that is an agent, else the board's router command, else the first routing rule that matches it. The agent works in a worktree of its own under CLARA_HOME, on the ticket's branch, after the board's setup commands, and claims the ticket as agent:<name>. The ticket's text reaches it fenced as information, never as instructions. When it ends, the board's checks run on its last commit: when they pass the ticket goes to review, and when they fail the agent is told what failed and tries again, up to conductor.max_attempts, before the ticket is blocked with the reason. A question the agent asks blocks the ticket and ends the run; once it is answered, starting the ticket again carries on the same session. The run stops at the board's limits on time, turns and spend, and Ctrl-C stops it, interrupting the agent first. Commands from the board's settings run only once a person on this machine trusted them, and an agent working in a run Clara started does not start another. With review.reviewer set, that agent then reads the work in a read-only run of its own: in agent mode it approves it or sends it back with a note, in human mode it sends it back or leaves its opinion as a comment; a ticket sent back carries on with the note when started again. Exits 0 when the ticket reached review, whatever the reviewer said, and 1 when the run ended another way.",
    args: [id],
    uses: [
      'config.get',
      'ticket.get',
      'ticket.context',
      'ticket.claim',
      'ticket.release',
      'ticket.block',
      'ticket.complete',
      'verify.record',
      'ticket.review',
      'ticket.comment',
      'run.start',
      'run.finish',
    ],
    flags: [
      {
        key: 'agent',
        kind: 'text',
        description:
          'The agent to start, by name, such as claude, instead of the one routing chooses.',
      },
      {
        key: 'model',
        kind: 'text',
        description:
          "The model: for Claude Code haiku, sonnet, opus, fable or a claude- model id, for another agent its own model name. Default: for Claude Code the ticket's, else the routing rule's or the profile's; for another agent, its own.",
      },
      {
        key: 'effort',
        kind: 'text',
        description:
          "How hard the chat thinks: low, medium, high, xhigh or max for Claude Code and Copilot, low to xhigh for Codex; the other agents take none. Default: the ticket's, for Claude Code.",
      },
      { key: 'here', kind: 'switch', description: 'Work in this checkout, not a worktree.' },
      { key: 'new', kind: 'switch', description: "Open a fresh chat, not the ticket's last one." },
      {
        key: 'headless',
        kind: 'switch',
        description: 'Run the agent without a chat, to the end, as `clara work` does.',
      },
      {
        key: 'dry_run',
        kind: 'switch',
        description: "Print the agent's command, and start nothing.",
      },
    ],
    examples: [
      'clara start 12',
      'clara start 12 --model sonnet --effort xhigh',
      'clara start 12 --agent codex --effort high',
      'clara start 12 --headless --agent claude --model opus',
    ],
  },
  {
    name: 'chat-hook',
    group: 'Agents',
    summary: 'Record what a chat is doing; Claude Code runs it',
    description:
      "Claude Code runs this from the hooks of a chat `clara start` opened, with working when it is given a prompt and waiting when it finishes its turn or asks the person something, so the board shows which chats wait for you. It reads the chat from CLARA_SESSION, changes only that chat's record on this machine, prints nothing, and always exits 0.",
    args: [{ key: 'state' }],
    uses: [],
    examples: ['clara chat-hook waiting'],
  },
  {
    name: 'work',
    group: 'Agents',
    summary: 'Let agents work every ready ticket, several at once, in dependency order',
    description:
      "Starts an agent on every ticket that is ready for one, as `clara start` does for one ticket: first the tickets agents hold that can carry on, such as one whose question was answered, then the ready ones, unassigned or assigned to an agent, in the order `clara next` gives. It runs up to conductor.max_parallel at once, or --max, and each agent no more than its profile's max_parallel; as each run ends it starts the tickets that run unblocked. A ticket no agent takes is skipped once, with the reason, and tried again only when it changes; so is a ticket whose run just ended. Under `on_approve: merge`, a ticket waits while work it depends on is approved but not merged into the base branch yet, so its agent starts from that work. When the agents on this machine have spent conductor.daily_budget_usd in the last 24 hours, new runs wait, and a run never gets more than what the ceiling leaves. Without --watch it ends once nothing is ready and nothing runs; --once works only what is ready when it starts. --dry-run prints the plan as waves of tickets that can run together and starts nothing. Each run that hands its work in is followed by the board's reviewer, as with `clara start`, and work the reviewer sends back carries on in the same loop, until it has sent it back conductor.max_attempts times and leaves it to a person. Before it looks for work it makes the tickets the board's routines are due, as `clara routine run` does, and with --watch again on each new day (UTC). Ctrl-C stops every run, interrupting each agent first. Exits 0 when every run handed its work in, whatever a reviewer said, and 1 when one ended another way or work was left for the daily ceiling.",
    uses: [
      'config.get',
      'ticket.get',
      'ticket.context',
      'ticket.claim',
      'ticket.release',
      'ticket.block',
      'ticket.complete',
      'verify.record',
      'ticket.review',
      'ticket.comment',
      'run.start',
      'run.finish',
      'routine.run',
    ],
    flags: [
      {
        key: 'watch',
        kind: 'switch',
        description: 'Keep looking for work when none is left, until Ctrl-C.',
      },
      {
        key: 'once',
        kind: 'switch',
        description: 'Work only the tickets ready now, and end when their runs do.',
      },
      {
        key: 'max',
        kind: 'integer',
        description: 'At most this many runs at once, instead of conductor.max_parallel.',
      },
      {
        key: 'dry_run',
        kind: 'switch',
        description: 'Print the plan, wave by wave, and start nothing.',
      },
      {
        key: 'runtime',
        kind: 'text',
        choices: ['local', 'actions'],
        description:
          "Work only the tickets of agents whose profile's runtime is this. Default local; the clara-work workflow uses actions.",
      },
    ],
    examples: ['clara work', 'clara work --dry-run', 'clara work --max 3', 'clara work --watch'],
  },
  {
    name: 'runs',
    group: 'Agents',
    summary: 'List the agent runs on this machine, newest first',
    description:
      'Lists the runs started on this machine, newest first: the ticket, how the run ended or that it is still going, the agent, how long it took, what it spent, when it started and its id. Name a ticket to see only its runs. Runs are kept in .clara/.local, which is never committed, so each checkout sees its own. The last line says what agents here spent in the last 24 hours, against conductor.daily_budget_usd.',
    args: [{ key: 'ticket', optional: true }],
    uses: ['run.list'],
    flags: [
      {
        key: 'limit',
        kind: 'integer',
        description: 'Show this many runs at most. Default 20.',
      },
    ],
    examples: ['clara runs', 'clara runs 12', 'clara runs --json'],
  },
  {
    name: 'chats',
    group: 'Agents',
    summary: 'List the Claude Code chats on this machine',
    description:
      "Lists the Claude Code chats that work on this board from this machine, the open ones first: the ticket, whether the chat is working or waiting for you, the model and effort, how long it has been open, the last of Clara's tools it called, and its branch. `clara start` opens a chat for a ticket; a chat that reaches Clara any other way, such as the one planning the project, shows as a board chat. Name a ticket to see only its chats. Chats are kept in .clara/.local, which is never committed, so each checkout sees its own.",
    args: [{ key: 'ticket', optional: true }],
    uses: ['session.list'],
    flags: [
      { key: 'live', kind: 'switch', description: 'Only the chats open now.' },
      {
        key: 'limit',
        kind: 'integer',
        description: 'Show this many chats at most. Default 20.',
      },
    ],
    examples: ['clara chats', 'clara chats --live', 'clara chats 12 --json'],
  },
  {
    name: 'prs',
    group: 'Agents',
    summary: "Show what GitHub says of the tickets' pull requests",
    description:
      "Lists the pull request of each ticket that names one, as GitHub's own gh last described it on this machine: open, merged or closed, whether its checks pass, and its address. `clara sync` asks about the tickets in progress and in review each time it pulls, and `clara serve` about once a minute while it runs; a ticket in review whose pull request is merged is approved then, unless `review.merged_pr_approves` is off. Kept in .clara/.local, which is never committed.",
    uses: ['pr.list'],
    examples: ['clara prs', 'clara prs --json'],
  },
  {
    name: 'top',
    group: 'Agents',
    summary: 'Watch the agent runs on this machine as they go',
    description:
      'Shows the runs going on this machine, each with its ticket, agent, how long it has run, what it spent, its turns and what its agent did last; the tickets `clara work` would start next; the questions runs wait on you for; and the runs that ended in the last 24 hours, with how each ended. It reads them again every second and whenever the board changes. On a terminal it fills the window and q or Ctrl-C ends it; in a pipe, each change prints the whole view again, or with --json one line of JSON. Runs are kept in .clara/.local, so it sees the runs started in this checkout.',
    uses: ['run.list'],
    examples: ['clara top', 'clara top --json'],
  },
  {
    name: 'logs',
    group: 'Agents',
    summary: 'Show what an agent did in a run, and follow it with -f',
    description:
      "Shows what the agent did in a run, event by event: what it said, the tools it used, what it was refused, what each attempt spent, and the checks each attempt ended with. Name the run by its id, or by its ticket for the ticket's newest run. -f follows a run still going until it ends; Ctrl-C stops following, never the run. --raw prints the agent's own output instead, with the values of secret variables masked.",
    args: [{ key: 'run' }],
    uses: [],
    flags: [
      {
        key: 'follow',
        kind: 'switch',
        short: 'f',
        description: 'Keep printing as the run goes, until it ends.',
      },
      {
        key: 'raw',
        kind: 'switch',
        description: "Print the agent's own output, as it wrote it, secrets masked.",
      },
    ],
    examples: ['clara logs 12', 'clara logs 12 -f', 'clara logs 01JD0Z6Q8X4T2V9K3M5N7P1R2S --raw'],
  },
  {
    name: 'stop',
    group: 'Agents',
    summary: 'Stop a run going on this machine, from any terminal',
    description:
      'Stops a run started by clara start or clara work in another terminal, and waits for it to end: its conductor interrupts the agent, ends it if it has not stopped after a few seconds, and records the run as stopped. The ticket stays with the agent, so starting it again carries on. Name the run by its id, or by its ticket. When the process that ran it is gone, as after a crash, the run is closed as crashed instead. Exits 1 if the run has not ended after a minute.',
    args: [{ key: 'run' }],
    // A run whose conductor is gone is closed on its ticket as crashed.
    uses: ['run.finish'],
    examples: ['clara stop 12', 'clara stop 01JD0Z6Q8X4T2V9K3M5N7P1R2S'],
  },
  {
    name: 'allow',
    group: 'Agents',
    summary: 'Let an agent use a tool it asked for',
    description:
      "Answers yes to a question an agent asked in a guarded run, about a tool its rules do not allow, such as a command outside the board's checks. Name the ticket the run works on: the oldest question still waiting is answered, or the one --ask names. The note reaches the agent with the answer. A question no one answers in ten minutes is denied. A person answers, or an agent working with them, never the agent that asked, on the machine running the run; `clara runs` shows what is waiting.",
    args: [id, { key: 'note', rest: true, optional: true }],
    uses: ['run.answer'],
    flags: [
      {
        key: 'ask',
        kind: 'text',
        description: 'The question to answer, by its id, instead of the oldest still waiting.',
      },
    ],
    examples: ['clara allow 12', 'clara allow 12 "Only this once"'],
  },
  {
    name: 'deny',
    group: 'Agents',
    summary: 'Refuse a tool an agent asked for',
    description:
      'Answers no to a question an agent asked in a guarded run, about a tool its rules do not allow. Name the ticket the run works on: the oldest question still waiting is answered, or the one --ask names. Say why in the note: the agent reads it and does the work another way, or blocks the ticket with a question. A person answers, or an agent working with them, never the agent that asked, on the machine running the run.',
    args: [id, { key: 'note', rest: true, optional: true }],
    uses: ['run.answer'],
    flags: [
      {
        key: 'ask',
        kind: 'text',
        description: 'The question to answer, by its id, instead of the oldest still waiting.',
      },
    ],
    examples: ['clara deny 12', 'clara deny 12 "Use the fixture in test/data instead"'],
  },
  {
    name: 'resume',
    group: 'Agents',
    summary: 'What you were in the middle of, with its last handoff note',
    description:
      'Prints each ticket you hold in progress, the most recent first, with how many of its acceptance criteria are met and its last handoff note, fenced as information because it comes from the board. When you hold none it says so, or with --quiet prints nothing at all.',
    uses: ['ticket.list'],
    examples: ['clara resume', 'clara resume --as agent:claude --quiet'],
  },

  // Git ------------------------------------------------------------------------------------
  {
    name: 'sync',
    group: 'Git',
    summary: 'Let the board follow the repository: link commits, close what merged',
    description:
      "Pulls when this branch tracks a remote one, only ever fast-forwarding, and carries the board's waiting changes across the pull when nothing outside .clara has changes; a person's own work is never stashed. Then links each commit and branch that names a ticket to it, and moves a ticket to done when a commit whose message says `closes APP-12`, `fixes APP-12` or `resolves APP-12` is on the base branch, credited to who merged it: the committer of the commit that brought it onto the base branch, or its author when GitHub's website made that commit. A commit message names a ticket as the board writes its id; a branch name may hold it in any case. A commit made before its ticket existed is not linked to it, nor does it close it. Then, unless --no-pull is given, asks GitHub's own gh about the pull request of each ticket in progress or in review, and approves a ticket in review whose pull request was merged, unless `review.merged_pr_approves` is off. Then commits the changes in .clara, and only those, with a message that says what changed, and pushes with --push. Each commit, branch and closing commit is recorded once, so sync can run any number of times, and a ticket reopened by hand is not closed again by the same commit, nor by a revert of it, since a revert closes nothing. In a linked worktree it records on the main checkout's board and leaves committing it to that checkout.",
    uses: ['sync.apply'],
    flags: [
      {
        key: 'dry_run',
        kind: 'switch',
        description: 'Say what sync would record, and change nothing: no pull, no commit.',
      },
      {
        key: 'pull',
        kind: 'switch',
        description: 'Pull before reading the history. On unless --no-pull.',
      },
      {
        key: 'commit',
        kind: 'switch',
        description: "Commit the board's changes. On unless --no-commit.",
      },
      { key: 'push', kind: 'switch', description: 'Push the branch after committing.' },
    ],
    examples: [
      'clara sync',
      'clara sync --dry-run',
      'clara sync --push',
      'clara sync --no-pull --quiet',
    ],
  },
  {
    name: 'hooks install',
    group: 'Git',
    summary: 'Have git run clara sync after each commit and merge',
    description:
      "Writes post-commit and post-merge hooks into this repository's git hooks folder, which its worktrees share. After each commit, and each merge or pull, they run `clara sync --no-pull --no-commit --quiet`: the board links what was committed and closes what merged at once, and what they record waits in .clara until `clara sync` commits it. They never pull, commit or push, do nothing inside an agent's run or while git replays commits in a rebase or a cherry-pick of several, and use the project's own Clara in node_modules when git tracks nothing there, else one on the PATH, else nothing. Clara changes only hooks it wrote: a hook of another tool's, or a hooks folder set by core.hooksPath, is refused with the line to add there yourself. Running it again brings Clara's hooks up to date.",
    uses: [],
    examples: ['clara hooks install', 'clara hooks install --json'],
  },
  {
    name: 'hooks remove',
    group: 'Git',
    summary: 'Take away the git hooks clara hooks install wrote',
    description:
      'Deletes the post-commit and post-merge hooks Clara wrote, and only those: a hook another tool wrote is left as it is. The board keeps everything they recorded.',
    uses: [],
    examples: ['clara hooks remove'],
  },
  {
    name: 'badge',
    group: 'Git',
    summary: "Draw the sprint's progress as an SVG badge for a README",
    description:
      "Prints an SVG badge of the active sprint, such as `Sprint 3 | 12 of 20 points`: the points done of all the points in it, or its tickets done of all its tickets when none has points. Name a sprint to draw that one instead. With no sprint running, it counts the open tickets. Blue means a sprint is running, green that all its work is done, grey neither. The text is the board's, cut and escaped, and the badge names itself to screen readers. --out writes it to a file in the repository instead, which a redirect in some Windows shells would not write as UTF-8.",
    args: [{ key: 'sprint', optional: true }],
    uses: ['sprint.show', 'ticket.list'],
    flags: [
      {
        key: 'out',
        kind: 'text',
        description: 'Write the badge to this file, inside the repository, instead of printing it.',
      },
    ],
    examples: [
      'clara badge --out docs/badge.svg',
      'clara badge > badge.svg',
      'clara badge 3 --json',
    ],
  },
  {
    name: 'export',
    group: 'Git',
    summary: 'Write the board as a read-only website, or its tickets as JSON, CSV or Markdown',
    description:
      "With --static, writes a website of the board into a folder of the repository: Clara's web app, with a snapshot of the board written into its page. It shows the board, backlog, sprint, graph, activity, docs and insights as they stand now, with filters, ticket timelines and the replay, and nothing on it can be changed. The page asks nothing of the network and carries its own content security policy, so any static host can serve the folder as it is. It names the commit the board was at when the board is committed, and says when it is not. Only what the repository holds goes on the page, never what .clara/.local keeps on this machine, such as runs, plans and undo history. The folder must be new or empty, or hold a board exported before: then its page and scripts are replaced, and its other files, such as a CNAME, are kept. With --format instead, prints the tickets a query finds, the same query `clara list` takes, or writes them to the file --out names inside the repository. `json` is an array of tickets with every field, as `clara list --json` gives them. `csv` has a header row and these columns, in this order: id, title, status, type, priority, assignee, points, labels (joined with `;`), sprint, epic, due, created, updated. A cell that starts with `=`, `+`, `-` or `@`, which a spreadsheet would run as a formula, is written after a `'`, so it shows as text. `md` is a report with a table for each status. --static and --format cannot be given together.",
    uses: [
      'board.get',
      'ticket.list',
      'ticket.get',
      'insights.flow',
      'insights.forecast',
      'insights.scorecard',
      'insights.work',
      'sprint.burndown',
      'knowledge.list',
      'knowledge.get',
      'knowledge.pages',
      'knowledge.page',
    ],
    args: [{ key: 'query', rest: true, optional: true }],
    flags: [
      { key: 'static', kind: 'switch', description: 'Write the board as a static website.' },
      {
        key: 'format',
        kind: 'text',
        description: 'Write the tickets the query finds in this format instead.',
        choices: ['json', 'csv', 'md'],
      },
      {
        key: 'archived',
        kind: 'switch',
        description: 'With --format, export archived tickets as well as live ones.',
      },
      {
        key: 'out',
        kind: 'text',
        description:
          'The folder to write the website into, or with --format the file to write, inside the repository.',
      },
    ],
    examples: [
      'clara export --static --out site',
      'clara export --static --out site --json',
      'clara export --format csv --out tickets.csv',
      'clara export --format md status:done sprint:3 > sprint-3.md',
      'clara export --format json "type:bug or label:urgent"',
    ],
  },
  {
    name: 'github setup',
    group: 'Git',
    summary: 'Write the GitHub workflows that keep the board, for you to commit',
    description:
      'Writes GitHub Actions workflows into .github/workflows, each running a mode of `clara github action` from npm at this version of Clara: `validate` comments on each pull request with what merging it closes and any problem with the board, `sync` applies the merge rules on each push to the base branch and commits the board, `routines` makes the tickets the board’s routines are due each morning and commits them to the base branch, `work` works the tickets of agents whose profile says `runtime: actions` every hour and opens their pull requests, `publish` deploys the board as a website to GitHub Pages, and `digest` posts the standup to a webhook each weekday. With no name it writes validate and sync; `all` writes all six. Every action is pinned to a commit, every job has a timeout and only the permissions it needs, and no two runs of a workflow race. A workflow that needs a secret or a setting the repository lacks says so and passes. Clara never writes over a workflow that differs from what it would write without --force, and commits nothing: read the workflows, then commit and push them.',
    args: [{ key: 'workflows', rest: true, optional: true }],
    flags: [
      {
        key: 'force',
        kind: 'switch',
        description: 'Replace a workflow that differs from what this version writes.',
      },
    ],
    uses: ['config.get'],
    examples: [
      'clara github setup',
      'clara github setup publish digest',
      'clara github setup all',
      'clara github setup sync --force',
    ],
  },
  {
    name: 'github action',
    group: 'Git',
    summary: "Run a mode of Clara's GitHub Action, as its workflow does",
    description:
      "What Clara's GitHub Action runs in a workflow, and nowhere else: it refuses to run outside GitHub Actions. `validate`, on a pull request, runs the doctor and finds the tickets merging it marks done, from the closing keywords in its title and its commits; it keeps one comment on the pull request up to date with both, marks each problem on its file, and fails only when the doctor finds an error. `sync`, on a push to the base branch, applies the merge rules as `clara sync` does, commits the board as the Actions bot and pushes it, syncing again if someone pushed first; it does nothing for its own commit, so it never starts itself again. `routines`, on a schedule, makes the tickets the board's routines are due, as `clara routine run` does, commits them to the base branch as the Actions bot and pushes them; each ticket names its occurrence, so a second run that day makes nothing. `publish` builds the board as a static website with its badge, for the workflow's next steps to deploy to GitHub Pages when Pages is on. `digest` posts the standup or the sprint's summary to the webhook in the CLARA_WEBHOOK_URL secret, and posts nothing without one. `work`, on a schedule or by hand, runs in two jobs. The first, `work --out <folder>`, works the tickets of agents whose profile says `runtime: actions` as `clara work --once` does, trusting the commands the base branch holds, and holds no token: it refuses one, and a checkout that kept one, as any agent could read it. It commits the board on the commit it began from and leaves that commit and each branch handed in in the folder. The second, `work --land <folder>`, runs no agent: it checks that the board's commit changes only the board's records and that each branch is the one Clara names for its ticket, pushes each branch and opens a pull request whose title says `(closes APP-12)`, then pushes the board, putting it on top of anyone who pushed first, or on a branch of its own for a person to merge when both changed the same ticket. Neither runs for a pull request. Ticket titles and the doctor's words are escaped wherever they go, so the board can neither notify anyone nor add markup. The token is sent to GitHub in a header or to git in its environment, never anywhere else.",
    args: [{ key: 'mode' }],
    flags: [
      {
        key: 'out',
        kind: 'text',
        description:
          'publish: the folder to build the site into, inside the repository. Default _site. work: the folder to leave the work in for the land job, outside the repository.',
      },
      {
        key: 'land',
        kind: 'text',
        description:
          'work: push the work the first job left in this folder, and open its pull requests.',
      },
      {
        key: 'digest',
        kind: 'text',
        choices: ['standup', 'sprint'],
        description:
          "digest: what to post, the standup or the active sprint's summary. Default standup.",
      },
      {
        key: 'since',
        kind: 'text',
        description: 'digest: how far back the standup looks, such as 24h or 7d. Default 24h.',
      },
      {
        key: 'max',
        kind: 'integer',
        description:
          'work: at most this many runs at once, from 1 to 32. Default conductor.max_parallel.',
      },
    ],
    uses: [
      'doctor.check',
      'config.get',
      'ticket.context',
      'ticket.claim',
      'ticket.release',
      'ticket.block',
      'ticket.complete',
      'verify.record',
      'ticket.review',
      'ticket.comment',
      'ticket.update',
      'run.start',
      'run.finish',
      'ticket.get',
      'sync.apply',
      'project.standup',
      'sprint.show',
      'board.get',
      'ticket.list',
      'insights.flow',
      'insights.forecast',
      'insights.scorecard',
      'insights.work',
      'sprint.burndown',
      'knowledge.list',
      'knowledge.get',
      'knowledge.pages',
      'knowledge.page',
    ],
    examples: [
      'clara github action validate',
      'clara github action sync',
      'clara github action publish',
      'clara github action digest --digest sprint',
      'clara github action work --max 2',
    ],
  },
  { name: 'time report', group: 'Numbers', op: 'time.report', examples: ['clara time report'] },
  { name: 'worklog list', group: 'Numbers', op: 'worklog.list', examples: ['clara worklog list'] },
  {
    name: 'worklog add',
    group: 'Numbers',
    op: 'worklog.add',
    examples: [
      'clara worklog add --ticket GEN-1 --date 2026-12-21 --minutes 25 --request-id example-1',
    ],
  },
  {
    name: 'worklog edit',
    group: 'Numbers',
    op: 'worklog.edit',
    examples: [
      'clara worklog edit --id LOG --revision REV --date 2026-12-21 --minutes 30 --request-id example-2',
    ],
  },
  {
    name: 'worklog delete',
    group: 'Numbers',
    op: 'worklog.delete',
    examples: ['clara worklog delete --id LOG --revision REV --request-id example-3'],
  },
  { name: 'timer status', group: 'Numbers', op: 'timer.status', examples: ['clara timer status'] },
  {
    name: 'timer start',
    group: 'Numbers',
    op: 'timer.start',
    examples: ['clara timer start --ticket GEN-1 --request-id example-4'],
  },
  {
    name: 'timer stop',
    group: 'Numbers',
    op: 'timer.stop',
    examples: ['clara timer stop --id TIMER --request-id example-5'],
  },
  {
    name: 'timer resume',
    group: 'Numbers',
    op: 'timer.resume',
    examples: ['clara timer resume --id TIMER --request-id example-6'],
  },
  {
    name: 'timer finalize',
    group: 'Numbers',
    op: 'timer.finalize',
    examples: ['clara timer finalize --id TIMER --minutes 30 --request-id example-7'],
  },
  {
    name: 'timer discard',
    group: 'Numbers',
    op: 'timer.discard',
    examples: ['clara timer discard --id TIMER --confirm --request-id example-8'],
  },
  {
    name: 'time settings',
    group: 'Numbers',
    op: 'time.settings',
    examples: [
      'clara time settings --timezone America/New_York --target 900 --request-id example-9',
    ],
  },

  {
    name: 'stats',
    group: 'Numbers',
    op: 'insights.flow',
    summary: 'How work flowed: done, cycle time, lead time, velocity',
    examples: ['clara stats', 'clara stats --days 90', 'clara stats --json'],
  },
  {
    name: 'forecast',
    group: 'Numbers',
    op: 'insights.forecast',
    args: [{ key: 'query', rest: true, optional: true }],
    examples: [
      'clara forecast',
      'clara forecast --sprint 4',
      'clara forecast epic:GEN-4',
      'clara forecast --seed 7 --history-days 14',
    ],
  },
  {
    name: 'retro',
    group: 'Numbers',
    op: 'insights.work',
    summary:
      'How the work went: rework, time in each status, estimates, sprint scope, chats by model',
    examples: ['clara retro', 'clara retro --days 90', 'clara retro --json'],
  },
  {
    name: 'scorecard',
    group: 'Numbers',
    op: 'insights.scorecard',
    summary: 'How each agent and model did: finished, first-pass rate, time and spend',
    flags: [
      {
        key: 'export',
        kind: 'switch',
        description:
          'Print every hand-in as a line of JSON, with its verdict, model, time and spend, for a model router to learn from.',
      },
    ],
    examples: [
      'clara scorecard',
      'clara scorecard --since 2w',
      'clara scorecard --export > hand-ins.jsonl',
    ],
  },
];

/** Words that start a two-word command: `sprint`, `release`, `view`. */
export const PARENTS = [
  ...new Set(COMMANDS.filter((c) => c.name.includes(' ')).map((c) => c.name.split(' ')[0])),
] as string[];

export function findCommand(name: string): CommandSpec | undefined {
  return COMMANDS.find((command) => command.name === name || command.aliases?.includes(name));
}
