# Getting started

Your first ten minutes with Clara: install it, make a board, add tickets, open the board in a
browser, connect a coding agent, let it work a ticket, and review what it hands in.

Every command here is in [CLI.md](CLI.md), with all its flags.

## What you need

- Node 22 or later.
- git, and a repository to put the board in.
- For agent runs: an agent CLI you have signed in to, such as Claude Code. You can try
  everything without one first with `clara demo`.

## Install

The package is `clara-ipm`. It installs one program under two names, `clara` and
`clara-ipm`, so either works in every example here. Install it in the repository whose board
it keeps:

```sh
npm install --save-dev clara-ipm
npx clara --version
```

To try it once without installing anything, use the package's name: `npx clara-ipm demo`.
`npx clara` finds Clara only once it is installed, because `clara` on npm is another package.

Installing it in the project matters for agents: `clara setup` writes `npx -y clara-ipm mcp`
into the agent's settings, and that finds the copy your project installed, at the version you
chose.

### From a clone

```sh
git clone https://github.com/sherwinvishesh/clara.git
cd clara
npm ci
npm run build
node dist/cli.js --version
```

`node dist/cli.js` is the `clara` command. To use a build of your own in another repository,
pack it and install the tarball there:

```sh
# in the Clara clone
npm pack
# in your project
npm install --save-dev /path/to/Clara/clara-ipm-1.1.0.tgz
npx clara --version
```


## Try it without an agent

```sh
clara demo
```

This makes a made-up project in a temporary folder and works it with scripted agents. No keys,
no agent CLI and no model are needed, and nothing leaves your machine. The board opens in your
browser and says on every screen that it is a simulation. Use `clara demo --headless` to see it
in the terminal instead. The folder is removed when you press Ctrl-C.

## Make a board

In your repository:

```sh
clara init
```

`clara init` asks for a ticket prefix (such as `WEB`, so tickets are `WEB-1`, `WEB-2`) and a
project name. It finds the checks your project already runs, such as `npm test`, the install
command your lockfile pins, and the agent CLIs on this machine. It writes a `.clara/` folder.
Use `--yes` to take every default.

Commit the folder to share the board:

```sh
git add .clara
git commit -m "chore: add the Clara board"
```

The board is plain files. [FORMAT.md](FORMAT.md) describes every one of them.

## Add tickets

```sh
clara add "Send sign-in links by email"
clara add Fix the flaky upload test -t bug -p p1 -l ci,tests
clara add "Expire links" --depends-on 1 --points 2
```

Then look at the board:

```sh
clara              # what needs you, what is in progress, what is ready
clara list         # every open ticket
clara board        # the board as columns
clara next         # the next ticket to work on
```

`clara list` takes a query, such as `clara list status:todo assignee:me`.
[QUERY.md](QUERY.md) has the whole language.

## Open the board in a browser

```sh
clara serve --open
```

This starts the web board on 127.0.0.1 and opens it. Only your browser can use it: the link
carries a fresh key, and other programs and websites are refused. The page follows the board as
it changes, from the commands, from an agent or from a `git pull`. Press Ctrl-C to stop it.

## Connect a coding agent

```sh
clara setup claude
```

This writes three things into the repository: Clara's MCP server in the agent's settings
(`.mcp.json`), Clara's skill (`.claude/skills/clara`), and a block in `CLAUDE.md` with the
board and the working agreement. The agent can then find work, claim it, ask questions and hand
it in through Clara's tools. [MCP.md](MCP.md) lists them.

The other agents are `codex`, `cursor`, `gemini`, `antigravity`, `opencode` and `copilot`.
Their setup is built from each agent's documentation and has not been tried against the real
program, so `clara agents` marks it as not yet run. See [STATUS.md](STATUS.md).

## Trust the board's commands

Clara runs your checks (and setup commands) on a run's work. Nothing from the board's settings
runs until a person on this machine has read the commands and said yes:

```sh
clara trust
```

## Work a ticket in a chat

At a terminal, start a ticket to open a chat on it:

```sh
clara start 1 --model sonnet --effort high
```

Claude Code opens in a git worktree of its own, on a branch named for the ticket, with what the
board has on the ticket as its first message. You talk to it as in any chat. It saves its
progress on the board, pushes the branch, opens a pull request and hands the ticket in for
review. It may not merge, force-push or push to your base branch. Start the ticket again to
carry the chat on, or add `--new` for a fresh one. The board's Agents page and `clara chats`
show every chat, and whether Claude Code is working or waiting for you.

On the board, a ticket's page has the same thing as a button: choose the agent, model and
effort, then Start in terminal (macOS, Linux and Windows), or copy the command.

Other agents open a chat the same way:

```sh
clara start 1 --agent codex --effort high
clara start 1 --agent gemini
```

Codex, Gemini CLI, Cursor, Copilot and Antigravity are supported. Each gets the same rules and
first message. Clara carries a Copilot chat on as it does Claude Code's, but opens a new chat
each time on the others. It cannot tell when they wait for you, and only Claude Code's own
settings block a merge or a force-push; the others are told the rules and keep their own
approval prompts.

## Let an agent work on its own

Start one ticket without a chat:

```sh
clara start 1 --headless --agent claude
```

Or let agents work every ready ticket, several at once:

```sh
clara work --dry-run   # the plan, wave by wave; starts nothing
clara work
```

Each run works in a git worktree of its own, on a branch named for the ticket, so your checkout
is never touched. When the agent ends, the board's checks run on its last commit. When they
pass the ticket goes to review. Follow runs with `clara runs`, `clara top` and `clara logs 1 -f`.

Agent runs cost money on the agent's own account. The board sets limits on time, turns, spend
per run and spend per day. [CONDUCTOR.md](CONDUCTOR.md) explains all of this.

If the agent asks a question, the ticket is blocked and shows in what needs you. Answer it and
start the ticket again:

```sh
clara answer 1 Fifteen minutes
clara start 1 --headless
```

## Review and approve

```sh
clara review 1                                   # summary, checks, criteria and diff
clara approve 1                                  # done, and the work lands
clara request-changes 1 "Links must not work twice"
clara reject 1 "We are not doing email sign-in after all"
```

By default, approving pushes the ticket's branch and opens a pull request with `gh`. The board
can merge locally instead, or land nothing. [REVIEW.md](REVIEW.md) has the details.

## Where next

- [WORKFLOW.md](WORKFLOW.md): the day-to-day loop, from planning to review.
- [BRAIN.md](BRAIN.md): the project's memory, and how agents read it.
- [CONCEPTS.md](CONCEPTS.md): tickets, statuses, claims, epics, sprints and the rest.
- [GITHUB.md](GITHUB.md): close tickets from commits, and the GitHub workflows.
- [FAQ.md](FAQ.md): common questions.
- [README.md](README.md): every doc.
