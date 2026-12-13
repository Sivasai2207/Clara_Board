/**
 * `clara trust` and `clara verify`: the two commands that run commands from the board's
 * config on this machine. Nothing from a repository's config runs until a person here has
 * read it and said yes (D8, D15), nor does an agent start while the repository holds files
 * it would load by itself that no one here has read (D-112). The answer lives under
 * `CLARA_HOME`, never in the board, so a pull cannot grant it and a change asks again.
 */

import { builtInAdapters } from '../library/conductor/adapters/index.js';
import { type CheckRun, runChecks } from '../library/conductor/gates.js';
import {
  commandsToTrust,
  filesToTrust,
  notifyToTrust,
  sameTrusted,
  type TrustedCommand,
  trustStore,
} from '../library/conductor/trust.js';
import { systemEnv } from '../library/env.js';
import { fail } from '../library/errors.js';
import { headCommit, uncommittedFiles } from '../library/git/repo.js';
import { isAgentActor } from '../library/model/ids.js';
import type { Config, Ticket } from '../library/model/types.js';
import { claraHome } from '../library/node/home.js';
import { loadBoard } from '../library/ops/load.js';
import { type AnyOperation, findOperation } from '../library/ops/registry.js';
import { pad, shown, width } from './colour.js';
import { checkLines, plural } from './print.js';
import type { Context } from './run.js';

type Custom = (context: Context, input: Record<string, unknown>) => Promise<number>;

/** Lines of a failing check's output shown under it. The full tail is in the timeline. */
const SHOWN_LINES = 20;

const op = (name: string) => findOperation(name) as AnyOperation;

/** The checkout Clara runs in: the linked worktree it was started in, or the main one. */
export function checkoutOf(context: Context): string {
  return context.place.worktree ?? context.place.root;
}

/**
 * The board's config, every command of the board that needs trust before it runs, the files
 * of this checkout that the agents Clara can start would load by themselves, and the webhooks
 * that need trust before they are sent anything (SPEC D14).
 */
export async function boardCommands(context: Context): Promise<{
  config: Config;
  commands: TrustedCommand[];
  files: TrustedCommand[];
  notify: TrustedCommand[];
}> {
  const config = (await context.call<{ config: Config }>(op('config.get'), {})).value.config;
  // The profiles too: a custom agent's command is trusted with the checks.
  const { agents } = await loadBoard(context.session().storage);
  // Every agent Clara ships, and any this Clara was given, whichever a run may start.
  const adapters = [...builtInAdapters(), ...(context.io.agents?.() ?? [])];
  return {
    config,
    commands: commandsToTrust(config, agents.values()),
    files: filesToTrust(
      checkoutOf(context),
      adapters.flatMap((adapter) => [
        ...(adapter.projectFiles ?? []),
        ...(adapter.chatFiles ?? []),
      ]),
    ),
    notify: notifyToTrust(config),
  };
}

/**
 * Everything there is to trust here, as a yes grants it: a yes replaces what was trusted, so
 * asking about part of it with less than this would forget the rest.
 */
export function everything(board: {
  commands: readonly TrustedCommand[];
  files: readonly TrustedCommand[];
  notify: readonly TrustedCommand[];
}): TrustedCommand[] {
  return [...board.commands, ...board.files, ...board.notify];
}

/** What a person is told before they trust these. */
function trustHeading(items: readonly TrustedCommand[], changed: boolean): string {
  const files = items.some((item) => item.kind === 'file');
  const webhooks = items.some((item) => item.kind === 'notify');
  if (webhooks) {
    if (changed)
      return 'What this board runs, sends or loads changed since you trusted it. It is now:';
    return 'This board sends its events to these webhooks, and runs or loads what is listed with them:';
  }
  const commands = items.some((item) => item.kind !== 'file');
  if (changed) {
    return files
      ? 'What this board runs, or its agents load, changed since you trusted it. It is now:'
      : 'The commands in this board changed since you trusted them. They are now:';
  }
  if (!files) return 'This board runs these commands on your machine:';
  return commands
    ? 'This board runs these commands on your machine, and agents load these files of it by themselves:'
    : 'Agents Clara starts here load these files of the repository by themselves:';
}

/**
 * The commands as a person reads them before trusting them. Each is printed whole, never cut
 * to the terminal's width, one line of it per line, and anything in it a terminal would obey
 * is shown instead (`shown`), so no part of a command can hide another part.
 */
function commandLines(context: Context, commands: readonly TrustedCommand[]): string[] {
  const p = context.printer.paint;
  const names = commands.map((command) =>
    command.kind === 'check' || command.kind === 'agent' || command.kind === 'file'
      ? command.name
      : command.kind === 'setup' || command.kind === 'notify'
        ? `#${command.name}`
        : '',
  );
  const kindWidth = Math.max(...commands.map((command) => width(command.kind)));
  const nameWidth = Math.max(...names.map((name) => width(name)));
  const lines: string[] = [];
  commands.forEach((command, index) => {
    // A file's last line break ends its last line; it is not a line of its own.
    const text = command.kind === 'file' ? command.run.replace(/\n$/, '') : command.run;
    const [first = '', ...rest] = text.split('\n');
    const label = `  ${p.dim(pad(command.kind, kindWidth))}  ${pad(names[index] as string, nameWidth)}  `;
    lines.push(`${label}${shown(first)}`);
    for (const line of rest) lines.push(`${' '.repeat(width(label))}${shown(line)}`);
  });
  return lines;
}

const yes = (answer: string | undefined) => /^\s*y(es)?\s*$/i.test(answer ?? '');

/**
 * Makes sure a person trusted these commands, or files, for this repository. Asks in the
 * terminal when it can, showing and trusting `all`, everything there is to trust here, so a
 * yes keeps what was trusted before; otherwise refuses with NOT_TRUSTED and says how.
 */
export async function ensureTrusted(
  context: Context,
  commands: readonly TrustedCommand[],
  all: readonly TrustedCommand[] = commands,
): Promise<void> {
  const store = trustStore(claraHome(context.io.env));
  const root = context.place.root;
  if (store.isTrusted(root, commands)) return;
  const changed = store.record(root) !== undefined;
  const ask = context.io.ask;
  const agent = isAgentActor(await context.actor());
  const shownAll = [
    ...all,
    ...commands.filter((command) => !all.some((each) => sameTrusted(each, command))),
  ];
  if (ask !== undefined && context.io.isTTY && !context.globals.json && !agent) {
    const p = context.printer.paint;
    const heading = trustHeading(shownAll, changed);
    context.io.stderr(
      `${[changed ? p.yellow(heading) : heading, ...commandLines(context, shownAll), ''].join(
        '\n',
      )}\n`,
    );
    if (yes(await ask('Trust them and run? [y/N] '))) {
      store.grant(root, shownAll, (context.io.clock ?? systemEnv()).clock.now());
      return;
    }
  }
  const what = commands.every((command) => command.kind === 'file')
    ? 'files an agent here would load by itself'
    : commands.every((command) => command.kind === 'notify')
      ? 'webhooks in this board'
      : 'commands in this board';
  throw fail(
    'NOT_TRUSTED',
    changed
      ? `The ${what} changed since they were trusted on this machine.`
      : `The ${what} have not been trusted on this machine.`,
    agent
      ? 'Ask a person on this machine to read them with `clara trust` and trust them with `clara trust --yes`.'
      : 'Read them with `clara trust`, then trust them with `clara trust --yes`.',
    { commands: commands.map(({ kind, name, run }) => ({ kind, name, run })) },
  );
}

// ------------------------------------------------------------------------------------------
// clara trust
// ------------------------------------------------------------------------------------------

export const trust: Custom = async (context, input) => {
  const p = context.printer.paint;
  const board = await boardCommands(context);
  // The board's commands, then the files its agents load by themselves, then its webhooks.
  const commands = everything(board);
  const store = trustStore(claraHome(context.io.env));
  const root = context.place.root;

  if (input.revoke === true) {
    if (input.yes === true) {
      throw fail('INVALID_INPUT', 'Choose --yes or --revoke, not both.', 'Write one of them.');
    }
    const had = store.revoke(root);
    if (context.globals.json) context.json({ trusted: false, revoked: had });
    else if (!context.globals.quiet) {
      context.out([
        had
          ? 'This board’s commands are no longer trusted on this machine.'
          : 'This board’s commands were not trusted on this machine.',
      ]);
    }
    return 0;
  }

  let trusted = store.isTrusted(root, commands);
  const changed = !trusted && store.record(root) !== undefined;
  if (!trusted && commands.length > 0) {
    // An agent may have read a ticket written to make it trust these commands, so only a
    // person grants trust. An agent can still read them, and anyone can take trust away.
    const agent = isAgentActor(await context.actor());
    if (input.yes === true && agent) {
      throw fail(
        'PERSON_ONLY',
        'Only a person can trust the commands in a board.',
        'Ask a person on this machine to read them with `clara trust` and trust them with `clara trust --yes`.',
        { commands: commands.map(({ kind, name, run }) => ({ kind, name, run })) },
      );
    }
    if (input.yes === true) {
      store.grant(root, commands, (context.io.clock ?? systemEnv()).clock.now());
      trusted = true;
    } else if (
      context.io.ask !== undefined &&
      context.io.isTTY &&
      !context.globals.json &&
      !agent
    ) {
      const heading = trustHeading(commands, changed);
      context.out([changed ? p.yellow(heading) : heading, ...commandLines(context, commands), '']);
      if (yes(await context.io.ask('Trust them? [y/N] '))) {
        store.grant(root, commands, (context.io.clock ?? systemEnv()).clock.now());
        trusted = true;
        context.out(['Trusted. `clara verify` will run them without asking.']);
      } else {
        context.out(['Not trusted. Nothing was run.']);
      }
      return 0;
    }
  }

  if (context.globals.json) {
    context.json({
      trusted: commands.length === 0 || trusted,
      changed,
      commands,
      file: store.path,
    });
    return 0;
  }
  if (context.globals.quiet) return 0;
  if (commands.length === 0) {
    context.out([
      'This board has no checks, setup commands or router, so there is nothing to trust.',
      p.dim('Add a check in .clara/config.json, under "checks".'),
    ]);
    return 0;
  }
  const run = board.commands.length;
  const load = board.files.length;
  const send = board.notify.length;
  const without =
    load === 0
      ? `This board runs ${plural(run, 'command')} on your machine:`
      : run === 0
        ? `Agents Clara starts here load ${plural(load, 'file')} of the repository by themselves:`
        : `This board runs ${plural(run, 'command')} on your machine, and agents load ${plural(load, 'file')} of it by themselves:`;
  const parts = [
    run > 0 ? `runs ${plural(run, 'command')} on your machine` : '',
    `sends its events to ${plural(send, 'webhook')}`,
    load > 0 ? `has ${plural(load, 'file')} agents load by themselves` : '',
  ].filter((part) => part !== '');
  context.out([
    send === 0
      ? without
      : `This board ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`}:`,
    ...commandLines(context, commands),
    '',
    trusted
      ? p.green('Trusted on this machine.')
      : changed
        ? p.yellow('Not trusted: they changed since they were trusted here.')
        : p.yellow('Not trusted on this machine yet.'),
    trusted
      ? p.dim('Stop trusting them with clara trust --revoke.')
      : p.dim('Trust them with clara trust --yes once you have read them.'),
  ]);
  return 0;
};

// ------------------------------------------------------------------------------------------
// clara verify
// ------------------------------------------------------------------------------------------

export const verify: Custom = async (context, input) => {
  const p = context.printer.paint;
  const board = await boardCommands(context);
  const { config, commands } = board;
  const ticket = (await context.call<{ ticket: Ticket }>(op('ticket.get'), { id: input.id })).value
    .ticket;
  const human = !context.globals.json && !context.globals.quiet;

  if (config.checks.length === 0) {
    if (context.globals.json) context.json({ ticket: ticket.id, passed: true, results: [] });
    else if (!context.globals.quiet) {
      context.out([
        'This board has no checks, so there is nothing to run.',
        p.dim(`Hand ${ticket.id} in with clara complete ${ticket.id} "<what you did>".`),
      ]);
    }
    return 0;
  }

  const checkout = checkoutOf(context);
  const commit = headCommit(checkout);
  if (commit === undefined) {
    throw fail(
      'GIT_ERROR',
      `${checkout} has no commit to check.`,
      'Checks run against a commit. Commit your work, then run `clara verify` again.',
    );
  }
  const dirty = uncommittedFiles(checkout) ?? [];
  if (dirty.length > 0) {
    const shown = dirty.slice(0, 5).join(', ');
    throw fail(
      'UNCOMMITTED_CHANGES',
      `${plural(dirty.length, 'file has', 'files have')} changes that are not committed: ${shown}${dirty.length > 5 ? ', …' : ''}.`,
      'The result is kept against a commit, so it must be the code that ran. Commit or stash the changes, then run `clara verify` again.',
      { files: dirty },
    );
  }

  await ensureTrusted(context, commands, [...commands, ...board.notify]);

  const short = commit.slice(0, 12);
  const clock = (context.io.clock ?? systemEnv()).clock;
  const nameWidth = Math.max(...config.checks.map((check) => check.name.length));
  if (human) context.out([`Checking ${p.bold(ticket.id)} at ${short}`]);
  const results: CheckRun[] = await runChecks(config.checks, {
    cwd: checkout,
    env: { ...context.io.env, CLARA_TICKET: ticket.id, CLARA_COMMIT: commit },
    now: () => clock.now().getTime(),
    onResult(result) {
      if (human) context.out(checkLines(p, result, { shown: SHOWN_LINES, width: nameWidth }));
    },
  });

  const recorded = await context.call<{ passed: boolean }>(op('verify.record'), {
    id: ticket.id,
    commit,
    results,
  });
  const passed = recorded.value.passed;
  const failed = results.filter((result) => !result.passed).length;
  if (context.globals.json) {
    context.json({ ticket: ticket.id, commit, passed, results });
  } else if (!context.globals.quiet) {
    if (passed) {
      context.out([
        p.green(`All ${plural(results.length, 'check')} passed on ${short}.`),
        ...(ticket.status === 'in_progress'
          ? [p.dim(`Hand it in: clara complete ${ticket.id} "<what you did>"`)]
          : []),
      ]);
    } else {
      context.out([
        p.red(`${failed} of ${plural(results.length, 'check')} failed on ${short}.`),
        p.dim(`Fix them, commit, and run clara verify ${ticket.id} again.`),
      ]);
    }
  }
  return passed ? 0 : 1;
};

/** The commit `clara complete` hands in when none is given: what the checkout has checked out. */
export function currentCommit(context: Context): string | undefined {
  return headCommit(checkoutOf(context));
}
