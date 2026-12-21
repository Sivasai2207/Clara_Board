/**
 * D15, supply chain: "no install scripts, no native modules, a committed lockfile, Actions
 * pinned to commit hashes with least-privilege permissions, published with provenance."
 *
 * Installing Clara must run nothing, and the code that builds and releases it must not be
 * swappable by whoever controls a tag or a registry entry. These tests read the manifest, the
 * lockfile and the workflows as they are committed, so a change that weakens any of them
 * fails here first.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => fs.readFileSync(join(ROOT, path), 'utf8');
const manifest = JSON.parse(read('package.json')) as Record<string, unknown>;

const WORKFLOWS = fs
  .readdirSync(join(ROOT, '.github', 'workflows'))
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();
const workflow = (name: string) => read(join('.github', 'workflows', name));
const archivedWorkflow = (name: string) =>
  read(join('docs', 'upstream-workflow-examples', name + '.txt'));

/** Every file under `dir`, as paths relative to the repository. */
function walk(dir: string): string[] {
  if (!fs.existsSync(join(ROOT, dir))) return [];
  return fs.readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** The lines of a workflow's top-level block `key:`, up to the next top-level key. */
function topBlock(text: string, key: string): string[] | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[a-z]/i.test(line));
  return [lines[start] as string, ...(end === -1 ? rest : rest.slice(0, end))];
}

/** The script of every `run:` step: one line, or the indented block after `run: |`. */
function runScripts(text: string): string[] {
  const lines = text.split('\n');
  const scripts: string[] = [];
  lines.forEach((line, at) => {
    const match = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
    if (match === null) return;
    const [, indent = '', value = ''] = match;
    if (!/^[|>][-+]?$/.test(value.trim())) {
      scripts.push(value);
      return;
    }
    const body: string[] = [];
    for (const next of lines.slice(at + 1)) {
      if (next.trim() !== '' && next.search(/\S/) <= indent.length) break;
      body.push(next);
    }
    scripts.push(body.join('\n'));
  });
  return scripts;
}

describe('installing Clara (D15)', () => {
  it('runs no script of its own when installed', () => {
    const scripts = (manifest.scripts ?? {}) as Record<string, string>;
    // npm runs these on the installer's machine; `prepare` also runs on an install from git.
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      expect(scripts, hook).not.toHaveProperty(hook);
    }
  });

  it('pulls in no other package when installed', () => {
    for (const field of [
      'dependencies',
      'optionalDependencies',
      'peerDependencies',
      'bundleDependencies',
      'bundledDependencies',
    ]) {
      const value = manifest[field];
      expect(value === undefined || Object.keys(value as object).length === 0, field).toBe(true);
    }
  });

  it('ships no native module, and loads none', () => {
    const shipped = (manifest.files as string[]).flatMap((entry) =>
      fs.existsSync(join(ROOT, entry)) && fs.statSync(join(ROOT, entry)).isDirectory()
        ? walk(entry)
        : [entry],
    );
    expect(shipped.filter((path) => /\.node$|binding\.gyp$|\.gyp$/.test(path))).toEqual([]);
    // The source the bundle is built from: no addon is loaded by any path.
    const source = [...walk('cli'), ...walk('library')].filter((path) => path.endsWith('.ts'));
    expect(source.length).toBeGreaterThan(50);
    for (const path of source) {
      const text = read(path);
      expect(text, path).not.toMatch(/process\.dlopen|\.node['"`]\)|node-gyp-build|bindings\(/);
    }
  });
});

describe('the lockfile (D15)', () => {
  const lock = JSON.parse(read('package-lock.json')) as {
    lockfileVersion: number;
    packages: Record<string, Record<string, unknown>>;
  };

  it('is committed, and agrees with the manifest', () => {
    expect(
      execFileSync('git', ['ls-files', '--', 'package-lock.json'], {
        cwd: ROOT,
        encoding: 'utf8',
      }).trim(),
    ).toBe('package-lock.json');
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3);
    const root = lock.packages[''] as Record<string, unknown>;
    expect(root.name).toBe(manifest.name);
    expect(root.devDependencies).toEqual(manifest.devDependencies);
    expect(root.dependencies).toBeUndefined();
  });

  it('pins every package to the npm registry by content hash', () => {
    const loose = Object.entries(lock.packages).filter(
      ([path, entry]) =>
        path !== '' &&
        entry.link !== true &&
        !(
          String(entry.resolved).startsWith('https://registry.npmjs.org/') &&
          String(entry.integrity).startsWith('sha512-')
        ),
    );
    expect(loose.map(([path]) => path)).toEqual([]);
  });

  it('is installed in CI without running any package’s install script', () => {
    // Two development tools have one (esbuild checks its binary, fsevents builds on macOS);
    // neither is needed, so CI and the release install with --ignore-scripts.
    for (const name of WORKFLOWS) {
      for (const script of runScripts(workflow(name))) {
        for (const line of script.split('\n')) {
          if (/\bnpm (ci|install|i)\b/.test(line)) expect(line, name).toContain('--ignore-scripts');
        }
      }
    }
  });
});

describe('the workflows (D15)', () => {
  it('enables only the read-only personal CI; does not install upstream publish workflows', () => {
    expect(WORKFLOWS).toEqual(['ci.yml']);
    for (const name of [
      'canary.yml',
      'release.yml',
      'pages.yml',
      'clara.yml',
      'codeql.yml',
      'dependency-review.yml',
      'pr-title.yml',
    ])
      expect(archivedWorkflow(name)).toContain('name:');
    const ci = workflow('ci.yml');
    expect(ci).toMatch(/contents: read/);
    expect(ci).not.toMatch(/npm publish|git push|vercel deploy|pull_request_target|secrets\./);
    expect(ci).toMatch(/test "\$SOURCE" = development/);
    expect(ci).toContain('npm test');
  });

  it('pin every action to a full commit hash, named by its version', () => {
    for (const name of WORKFLOWS) {
      const uses = [...workflow(name).matchAll(/^\s*(?:- )?uses: *(.+)$/gm)].map((match) =>
        (match[1] as string).trim(),
      );
      expect(uses.length, name).toBeGreaterThan(0);
      for (const use of uses) {
        // Clara's own action, from the same commit as the workflow: nothing outside to pin.
        if (use === './action') continue;
        // A tag or branch can be moved to other code; a commit hash cannot.
        expect(use, name).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
      }
    }
  });

  it('install tools at a version someone chose, never whatever is newest', () => {
    // Node is named by its major line, whose updates are security fixes; anything named
    // latest, or by a range, changes under the build without a commit saying so.
    for (const name of WORKFLOWS) {
      const versions = [...workflow(name).matchAll(/^\s*([a-z]+)-version: *(.+)$/gm)];
      for (const [, tool, value = ''] of versions) {
        const what = `${name}: ${tool}-version`;
        expect(value.trim(), what).not.toMatch(/latest|\*|\^|~|\bx\b|lts|canary|nightly/i);
        if (!value.includes('${{')) {
          expect(value.trim(), what).toMatch(tool === 'node' ? /^\d+$/ : /^\d+\.\d+\.\d+$/);
        }
      }
    }
  });

  it('read by default, and write only where a job needs it', () => {
    // The one write each job needs, and why: CodeQL uploads its findings; Clara's own board
    // comments on a pull request when it checks it, and its sync, started by hand, commits the
    // board; Pages deploys the board's page and proves to GitHub which workflow built it. The
    // release, in order of its jobs: release-please opens the release pull request and creates
    // the release (contents, pull-requests), publishing proves to npm where the package was
    // built (id-token), and the last job moves the Action's major tag (contents). The canary
    // proves the same to npm.
    const writes: Record<string, string[]> = {
      'codeql.yml': ['security-events'],
      'release.yml': ['contents', 'pull-requests', 'id-token', 'contents'],
      'canary.yml': ['id-token'],
      'clara.yml': ['pull-requests', 'contents'],
      'pages.yml': ['pages', 'id-token'],
    };
    for (const name of WORKFLOWS) {
      const text = workflow(name);
      const top = topBlock(text, 'permissions');
      expect(top, `${name} sets no permissions of its own`).toBeDefined();
      expect((top as string[]).join('\n'), name).not.toMatch(/write/);
      expect(text, name).not.toMatch(/write-all/);
      const granted = [...text.matchAll(/^\s+([a-z-]+): write\s*$/gm)].map(
        (match) => match[1] as string,
      );
      expect(granted, name).toEqual(writes[name] ?? []);
    }
  });

  it('give a pull request from a fork no token that can write, and run none of its code with one', () => {
    for (const name of WORKFLOWS) {
      const text = workflow(name);
      if (!/^\s+pull_request_target:/m.test(text)) continue;
      // pull_request_target runs with the base repository's token. Safe only when the
      // workflow checks out nothing and runs nothing: it reads the pull request's title.
      expect(text, name).not.toMatch(/actions\/checkout/);
      expect(runScripts(text), name).toEqual([]);
      expect(topBlock(text, 'permissions')?.join('\n'), name).not.toMatch(/write/);
    }
  });

  it('pass what a stranger can type into a script through the environment, never inline', () => {
    // `${{ github.event.pull_request.title }}` inside a script is pasted into the shell before
    // it runs; through `env:` it stays a value.
    for (const name of WORKFLOWS) {
      for (const script of runScripts(workflow(name))) {
        expect(script, name).not.toContain('${{');
      }
    }
  });

  it('check out without keeping the token on disk', () => {
    for (const name of WORKFLOWS) {
      const text = workflow(name);
      const checkouts = text.split(/^\s*- uses: actions\/checkout@/m).slice(1);
      for (const step of checkouts) {
        expect(step.split(/^\s*- /m)[0], name).toMatch(/persist-credentials: false/);
      }
    }
  });
});

describe('inert upstream release examples (D15)', () => {
  const release = archivedWorkflow('release.yml');
  const canary = archivedWorkflow('canary.yml');

  it('starts on a push to main or by a person, never from a pull request or another workflow', () => {
    // A release is a person's decision: merging the release pull request, which is a push to
    // main, or starting the workflow by hand. Nothing a stranger opens can start it.
    const on = (topBlock(release, 'on') as string[]).join('\n');
    expect(on).toMatch(/workflow_dispatch:/);
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]$/m);
    expect(on).not.toMatch(/\b(pull_request|pull_request_target|schedule|release|workflow_run):/);
    const next = (topBlock(canary, 'on') as string[]).join('\n');
    expect(next).toBe('on:\n  push:\n    branches: [main]\n');
  });

  it('publishes nothing unless the repository variable says so', () => {
    // Every job that can publish, tag or release names the switch in its condition.
    for (const [name, text] of [
      ['release.yml', release],
      ['canary.yml', canary],
    ] as const) {
      const conditions = [...text.matchAll(/^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/gm)].map(
        (match) => (match[1] ?? match[2] ?? '').replace(/\s+/g, ' '),
      );
      const jobs = (topBlock(text, 'jobs') ?? []).filter((line) => /^ {2}[a-z-]+:$/.test(line));
      expect(jobs.length, name).toBeGreaterThan(0);
      expect(conditions, name).toHaveLength(jobs.length);
      for (const condition of conditions) expect(condition, name).toMatch(/vars\.CLARA_PUBLISH/);
    }
    expect(release).toMatch(/skip-github-release: \$\{\{ vars\.CLARA_PUBLISH != 'true' \}\}/);
  });

  it('publishes with provenance, after every gate, from the version a person confirmed', () => {
    const scripts = runScripts(release).join('\n');
    const publishes = scripts.split('\n').filter((line) => /\bnpm publish\b/.test(line));
    expect(publishes.length).toBeGreaterThan(0);
    for (const line of publishes) expect(line).toMatch(/npm publish --provenance --access public/);
    const gates = scripts.indexOf('node scripts/ci.mjs');
    expect(gates).toBeGreaterThan(-1);
    expect(gates).toBeLessThan(scripts.indexOf('npm publish'));
    expect(scripts).toMatch(/require\('\.\/package\.json'\)\.version/);
    // The token, when there is one, is read from the environment; it is never written out.
    expect(release).not.toMatch(/_authToken=\$\{\{/);
  });

  it('publishes a canary with provenance, under next, after every gate, with no token', () => {
    const scripts = runScripts(canary).join('\n');
    const publishes = scripts.split('\n').filter((line) => /\bnpm publish\b/.test(line));
    expect(publishes).toEqual(['npm publish --provenance --access public --tag next']);
    const gates = scripts.indexOf('node scripts/ci.mjs');
    expect(gates).toBeGreaterThan(-1);
    expect(gates).toBeLessThan(scripts.indexOf('npm publish'));
    // Trusted publishing only: no secret reaches this workflow at all.
    expect(canary).not.toMatch(/secrets\./);
  });
});
