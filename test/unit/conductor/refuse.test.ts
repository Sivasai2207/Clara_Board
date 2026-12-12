import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { refusalHook, refusedCommand } from '../../../library/conductor/adapters/common.js';
import { tempDir } from '../../helpers/tmp.js';

describe('refusedCommand: a shell command that writes a file the rules cannot see', () => {
  it.each([
    ['git log --output=/home/me/.bashrc'],
    ['git diff --output /home/me/.bashrc'],
    ['git show --out""put=x'],
    ["git blame --out'put'=x f.txt"],
    ['git log --out\\put=x'],
    ['git log --out{put=x,}'],
    ['git log --outp[u]t=x'],
    ['g""it log --output=x'],
    ['/usr/bin/git log --output=x'],
    ['git status && git log --output=x'],
  ])('refuses git’s --output, however it is written: %s', (command) => {
    expect(refusedCommand(command)).toMatch(/--output writes to any file/);
  });

  it.each([
    ['git log > /home/me/.bashrc'],
    ['git log >> x'],
    ['git log >| x'],
    ['git log &> x'],
    ['git log >&x'],
    ['git log 1>x'],
    ['git log <> x'],
    ['git log > >(tee x)'],
    ['git log >'],
    ['git log > "x"'],
    ['npm test > report.txt'],
    // `>&` followed by more than a stream's number names a file: bash writes `2file` here.
    ['git log >&2file'],
    ['git log 2>&1x'],
    ['git log >&2"x"'],
    ["git log >&2'x'"],
    ['git log >&2\\x'],
    ['git log >&2$X'],
    ['git log >&-x'],
    ['git log >&--'],
  ])('refuses a redirection to a file, from any command: %s', (command) => {
    expect(refusedCommand(command)).toMatch(/sends output to a file/);
  });

  it.each([
    ['git log $OUT'],
    ['git log `printf x`'],
    ['git log "$(printf x)"'],
    ['git log $((1))'],
  ])('refuses a git command that could become something else: %s', (command) => {
    expect(refusedCommand(command)).toMatch(/could become any command/);
  });

  it.each([
    ['git log --oneline -5'],
    ['git diff main...HEAD'],
    ['git log 2>/dev/null'],
    ['git log >/dev/null 2>&1'],
    ['git log 2>&1 | head -20'],
    ['git log >&2'],
    ['git log 2>&1;git status'],
    ['git log >&2|cat'],
    ['git log 3>&1-'],
    ['git log >&-'],
    ['git show HEAD@{1}'],
    ['git log -- output.txt'],
    ["git log --format='%h $not-expanded'"],
    ['git commit -m "Use a -> b"'],
    ["git commit -m 'Map x => y'"],
    ['npm test'],
    ['echo $HOME'],
  ])('lets an ordinary command through: %s', (command) => {
    expect(refusedCommand(command)).toBeUndefined();
  });
});

describe('refusalHook: the program Claude Code runs before each tool call', () => {
  const hook = () => {
    const file = join(tempDir('clara-hook-'), 'refuse.mjs');
    writeFileSync(file, refusalHook());
    return (input: string) =>
      spawnSync(process.execPath, [file], { input, encoding: 'utf8', timeout: 20_000 });
  };

  it('refuses a call the check refuses, with exit code 2 and the reason', () => {
    const run = hook();
    const call = { tool_name: 'Bash', tool_input: { command: 'git log --out""put=x' } };
    const ran = run(JSON.stringify(call));
    expect(ran.status).toBe(2);
    expect(ran.stderr).toMatch(/^Clara refused this command\. git’s --output writes to any file/);
  });

  it('lets other calls through, and other tools', () => {
    const run = hook();
    const git = { tool_name: 'Bash', tool_input: { command: 'git log --oneline' } };
    expect(run(JSON.stringify(git)).status).toBe(0);
    const read = { tool_name: 'Read', tool_input: { file_path: '/x > y' } };
    expect(run(JSON.stringify(read)).status).toBe(0);
  });

  it('works when Clara runs from source, compiled by tsx with its function names kept', () => {
    const folder = tempDir('clara-hook-tsx-');
    const common = pathToFileURL(join(process.cwd(), 'library/conductor/adapters/common.ts')).href;
    const writer = join(folder, 'write.ts');
    writeFileSync(
      writer,
      `import { refusalHook } from ${JSON.stringify(common)};\nprocess.stdout.write(refusalHook());\n`,
    );
    const loader = pathToFileURL(join(process.cwd(), 'node_modules/tsx/dist/loader.mjs')).href;
    const made = spawnSync(process.execPath, ['--import', loader, writer], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(made.status, made.stderr).toBe(0);
    expect(made.stdout).toContain('__name(');
    const file = join(folder, 'refuse.mjs');
    writeFileSync(file, made.stdout);
    const run = (command: string) =>
      spawnSync(process.execPath, [file], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf8',
        timeout: 20_000,
      });
    expect(run('git add work/APP-1.txt').status).toBe(0);
    expect(run('git log --output=x').status).toBe(2);
  });

  it('refuses a call it cannot read', () => {
    const ran = hook()('not json');
    expect(ran.status).toBe(2);
    expect(ran.stderr).toMatch(/could not read this call/);
  });
});
