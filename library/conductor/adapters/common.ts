/**
 * What the adapters for agents other than Claude Code share (D8, D-112): reading a line of
 * JSON, the one text an agent with no separate place for instructions is given, the lock on
 * an open run, and the probe for a version.
 */
import { join } from 'node:path';
import type { AgentRequest, Detection, ParserContext, RunEvent } from '../adapter.js';
import type { Probe } from '../probe.js';
import { oneLine, shown } from '../summary.js';

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A count an agent reported, or 0 for anything that is not one. */
export const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/** A string that says something, or undefined. */
export const words = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** A line of JSON as an object, or undefined for a line that is not one. */
export function jsonLine(line: string): Json | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A second lock behind the conductor's: nothing builds a run that skips every prompt unless a
 * person on this machine said yes to it for this repository.
 */
export function requireConsent(request: AgentRequest): void {
  if (request.permissions === 'open' && request.openConsent !== true) {
    throw new Error('An open run needs this machine’s consent for the repository.');
  }
}

/**
 * The run's rules, then the message: one text, for an agent with no place for instructions of
 * its own apart from the files of the repository it works in.
 */
export function wholePrompt(request: AgentRequest): string {
  return `${request.instructions}\n\n---\n\n${request.prompt}`;
}

/** Where the whole prompt is written for an agent that is pointed at it. */
export const promptPath = (request: AgentRequest): string => join(request.scratch, 'prompt.md');

/**
 * The words that point an agent at its prompt in a file, for an agent whose only documented
 * way to take a prompt is an argument. A file keeps a long ticket off the command line, where
 * every system has a limit and anyone on the machine can read it.
 */
export function pointer(request: AgentRequest): string {
  return `Your instructions and your work for this run are in the file ${promptPath(request)}. Read all of it before you do anything else, then do what it says.`;
}

/**
 * The version a CLI prints, such as `0.48.1` in `codex-cli 0.48.1`, without the full stop of a
 * sentence it ends (`version 1.0.112.`).
 */
export function versionIn(text: string): string | undefined {
  return /\d+\.\d+\.\d+[\w.+-]*/.exec(text)?.[0].replace(/[.+-]+$/, '');
}

/**
 * Whether the CLI is here, by `<command> --version`. Whether it is signed in is left unknown:
 * none of these CLIs documents a way to ask without a network call.
 */
export async function detectVersion(
  probe: Probe,
  command: string,
  prefix: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<Detection> {
  const found = await probe(command, [...prefix, '--version'], env);
  if (found === undefined || found.code !== 0) return { installed: false };
  const version = versionIn(found.stdout);
  return { installed: true, ...(version !== undefined && { version }) };
}

/**
 * Collects the pieces of a message an agent streams, so the log shows it once, whole, rather
 * than a line per fragment. `flush` gives what was collected as one text event.
 */
export function textBuffer(): { add(text: string): void; flush(): RunEvent[] } {
  let collected = '';
  return {
    add(text) {
      collected += text;
    },
    flush() {
      const text = collected.trim();
      collected = '';
      return text === '' ? [] : [{ type: 'text', text }];
    },
  };
}

/** The end of a failed call's errors, for its result. */
export function failure(agent: string, exitCode: number | null, stderr: string): string {
  const errors = stderr.trim().slice(-600);
  return `${agent} stopped with exit code ${exitCode ?? 'none'}.${errors === '' ? '' : ` ${errors}`}`;
}

/**
 * What an adapter keeps: the agent's id, its options for tests, and its probe. Each adapter
 * takes these so a test can point it at the fake agent and a probe of its own.
 */
export interface AdapterOptions {
  /** The command to run. Each adapter has its default. */
  command?: string;
  /** Arguments put before the adapter's own, such as a script for `node`. */
  args?: readonly string[];
  probe?: Probe;
}

/** Where a tool's input names a file, in the names the agents use. */
const PATH_KEYS = ['file_path', 'absolute_path', 'filePath', 'path', 'dir_path', 'directory'];
/** What else says what a tool call is about, in order. */
const WHAT_KEYS = ['pattern', 'query', 'url', 'description', 'prompt'];

/**
 * One line about a tool call for an agent whose tools Clara does not know by name: `shell: npm
 * test` for a command, `write_file src/a.ts` for a path, else the first thing that says what
 * it is about. Masked before it is cut, like every summary.
 */
export function toolLine(name: string, input: unknown, context: ParserContext): string {
  const args = isObject(input) ? input : {};
  const command = words(args.command) ?? words(args.cmd);
  let line = name;
  if (command !== undefined) {
    const [first = ''] = command.trim().split('\n');
    line = `${name}: ${first}`;
  } else {
    const path = PATH_KEYS.map((key) => words(args[key])).find((value) => value !== undefined);
    const what = WHAT_KEYS.map((key) => words(args[key])).find((value) => value !== undefined);
    if (path !== undefined) line = `${name} ${shown(path, context.cwd)}`;
    else if (what !== undefined) line = `${name} ${what}`;
  }
  return oneLine(context.mask(line));
}

/** Whether an agent's words about a tool that failed say it was not allowed to run. */
export const saysDenied = (text: string): boolean =>
  /\b(denied|not allowed|disallowed|rejected|permission|approval)\b/i.test(text);

/**
 * Git commands a guarded run may use, by prefix, beside the board's own commands: reading the
 * history and committing. Pushing is the conductor's job, after review.
 */
export const GIT_ALLOWED = [
  'git status',
  'git diff',
  'git log',
  'git show',
  'git ls-files',
  'git rev-parse',
  'git blame',
  'git add',
  'git commit',
];

/** Refused in every profile, by prefix, as Claude Code's `ALWAYS_DENIED` refuses them. */
export const GIT_DENIED = [
  'git push',
  'git reset --hard',
  'git clean',
  'git checkout -f',
  'git checkout --force',
  'git branch -D',
  'git branch --delete --force',
  'git rebase',
  'git worktree',
  'git filter-branch',
  'git update-ref',
  'gh pr create',
  'gh pr merge',
];

/**
 * The git reads that take `--output`, which writes what they print to any file the person can
 * write. A rule that allows one of them with any arguments allows that too, so an agent whose
 * rules cannot refuse the option gets these only with no arguments at all.
 */
export const GIT_READS_WITH_OUTPUT = ['git diff', 'git log', 'git show', 'git blame'];

/**
 * Why a shell command is refused in a run whatever its rules allow, or undefined. A rule that
 * allows `git log *` lets through two ways to write any file the person can write, as the
 * person: git's `--output`, and a redirection. No rule over the words catches them however
 * they are quoted or split, so the words are read here as the shell reads them, with quotes
 * and escapes removed, and the command is refused when:
 *
 * - it sends output to a file: any redirection but to `/dev/null` or to another stream;
 * - a git command names `--output`, with braces and brackets taken out first;
 * - a git command has `$` or a backtick outside single quotes, which could become anything.
 *
 * It uses nothing outside itself, since Claude Code's hook runs its source as it stands.
 */
export function refusedCommand(command: string): string | undefined {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote = '';
  let expands = false;
  let redirect = false;
  let writes = false;
  const finish = () => {
    if (inWord) {
      if (redirect && word !== '/dev/null') writes = true;
      redirect = false;
      words.push(word);
    }
    word = '';
    inWord = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command.charAt(i);
    if (quote === "'") {
      if (char === "'") quote = '';
      else word += char;
      continue;
    }
    if (char === '\\') {
      word += command.charAt(i + 1);
      inWord = true;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = '';
      else word += char;
      if (char === '$' || char === '`') expands = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (/\s/.test(char)) {
      finish();
      continue;
    }
    if (';&|()<>'.includes(char)) {
      finish();
      // An operator where the file of a redirection should be.
      if (redirect) writes = true;
      redirect = false;
      let next = i + 1;
      if (char === '<' && command.charAt(next) === '>') {
        // `<>` opens a file for writing too.
        redirect = true;
        i = next;
      } else if (char === '>') {
        if (command.charAt(next) === '>' || command.charAt(next) === '|') next += 1;
        if (command.charAt(next) === '&') {
          let end = next + 1;
          while (/[0-9-]/.test(command.charAt(end))) end += 1;
          // `>&2` copies another stream and `>&-` closes one, but only when the word ends
          // there: `>&2file`, `>&2"x"` and `>&-x` write a file named by the whole word.
          const stream = command.slice(next + 1, end);
          const after = command.charAt(end);
          const ends = after === '' || /\s/.test(after) || ';&|()<>'.includes(after);
          if (/^(?:[0-9]+-?|-)$/.test(stream) && ends) next = end;
          else {
            redirect = true;
            next += 1;
          }
        } else redirect = true;
        i = next - 1;
      }
      continue;
    }
    if (char === '$' || char === '`') expands = true;
    word += char;
    inWord = true;
  }
  finish();
  if (redirect || writes) {
    return 'It sends output to a file, which the rules cannot see. Write files with the editing tools, and send output only to /dev/null.';
  }
  if (!words.some((each) => each === 'git' || each.endsWith('/git'))) return undefined;
  if (words.some((each) => each.replace(/[{}[\],]/g, '').includes('--output'))) {
    return 'git’s --output writes to any file. Read what the command prints instead.';
  }
  if (expands) {
    return 'A git command with $ or a backtick could become any command. Write it out in full.';
  }
  return undefined;
}

/**
 * A program that refuses what `refusedCommand` refuses, as a Claude Code `PreToolUse` hook: it
 * reads the tool call as JSON on standard input and exits 2, which refuses the call, with the
 * reason on standard error. A call it cannot read is refused too.
 */
export function refusalHook(): string {
  return [
    '// Written by Clara for one run: refuses a shell command that writes a file the rules',
    '// cannot see. See refusedCommand in Clara’s source.',
    // A compiler that keeps function names, as tsx does when Clara runs from source, wraps the
    // inner functions in a helper of this name, which the hook would otherwise lack.
    'const __name = (value) => value;',
    refusedCommand.toString(),
    'let text = "";',
    'process.stdin.setEncoding("utf8");',
    'for await (const chunk of process.stdin) text += chunk;',
    'let why;',
    'try {',
    '  const call = JSON.parse(text);',
    '  if (call.tool_name === "Bash") why = refusedCommand(String(call.tool_input?.command ?? ""));',
    '} catch {',
    '  why = "Clara could not read this call, so it is refused.";',
    '}',
    'if (why !== undefined) {',
    '  process.stderr.write("Clara refused this command. " + why + "\\n");',
    '  process.exit(2);',
    '}',
    '',
  ].join('\n');
}

/** A declared command, and each command in it when it chains several, as prefixes to allow. */
export function commandParts(command: string): string[] {
  const whole = command.trim();
  const parts = whole.split(/&&|\|\||;|\|/).map((part) => part.trim());
  return [...new Set([whole, ...parts])].filter((part) => part !== '' && !part.includes('\n'));
}
