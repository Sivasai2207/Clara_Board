/**
 * D15, privacy: "no telemetry, no update checks, no network calls beyond the ones the user
 * configured." Clara has nobody to call. The board is files in the repository, git is asked
 * only about the checkout, and the only other programs it starts are the ones a person chose:
 * their editor, the checks they trusted, the agents they installed. What leaves the machine is
 * landing work a person approved, to the remote and with the `gh` they set up, and a message to
 * each webhook the board's `notify` names, once a person on this machine trusted them (D14).
 *
 * Two kinds of test hold it to that. One runs every command a person or an agent would, with
 * every way out of the process trapped, and expects the trap to stay empty. The other reads
 * the source: which of Node's modules it loads, and which programs it starts, so that a new
 * way out is a change someone has to explain here.
 */
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliSession } from '../helpers/cli.js';

const ROOT = join(import.meta.dirname, '..', '..');
const AGENT = ['--as', 'agent:claude'];
const CLOSED = 'The network is closed in this test.';

/** What tried to leave the process while the trap was set. */
const attempts: string[] = [];

/**
 * Traps every way Node reaches the network: sockets (which HTTP, TLS and `fetch` are built
 * on), name lookups, UDP, and `fetch` itself. Each records the attempt and fails it.
 */
function trapNetwork(): void {
  attempts.length = 0;
  const refuse = (what: string) => {
    attempts.push(what);
    throw new Error(CLOSED);
  };
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(((...args: unknown[]) => {
    // `net.connect` passes its arguments on as one list; a direct call passes options.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const { host, port, path } = (typeof first === 'object' && first !== null ? first : {}) as {
      host?: string;
      port?: number;
      path?: string;
    };
    return refuse(`socket ${path ?? `${host ?? 'localhost'}:${port ?? String(first)}`}`);
  }) as never);
  vi.spyOn(dns, 'lookup').mockImplementation(((host: string) => refuse(`dns ${host}`)) as never);
  vi.spyOn(dns, 'resolve').mockImplementation(((host: string) => refuse(`dns ${host}`)) as never);
  vi.spyOn(dns.promises, 'lookup').mockImplementation((async (host: string) =>
    refuse(`dns ${host}`)) as never);
  vi.spyOn(dgram, 'createSocket').mockImplementation((() => refuse('udp')) as never);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
    refuse(`fetch ${String(input)}`),
  );
}

/** Every `.ts` file under the folders the package is built from. */
function source(): string[] {
  const walk = (dir: string): string[] =>
    fs.readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return walk(path);
      return path.endsWith('.ts') ? [path] : [];
    });
  return [...walk('cli'), ...walk('library'), ...walk('mcp'), ...walk('server')];
}
const text = (path: string) => fs.readFileSync(join(ROOT, path), 'utf8');

describe('no call home (D15)', () => {
  beforeEach(trapNetwork);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('notices a call when one is made, so an empty trap means something', async () => {
    await expect(fetch('https://telemetry.example.com/v1')).rejects.toThrow(CLOSED);
    expect(() => net.connect(443, 'updates.example.com')).toThrow(CLOSED);
    expect(() => dns.lookup('example.com', () => {})).toThrow(CLOSED);
    expect(() => dgram.createSocket('udp4')).toThrow(CLOSED);
    expect(attempts).toEqual([
      'fetch https://telemetry.example.com/v1',
      'socket updates.example.com:443',
      'dns example.com',
      'udp',
    ]);
  });

  it('makes none from any command, as a person or an agent, from setup to release', async () => {
    const s = cliSession({ git: true });
    const passing = `"${process.execPath}" -e "process.exit(0)"`;
    // Each command must succeed: a refusal could end before the code that would call out.
    for (const args of [
      ['--version'],
      ['help'],
      ['add', '--help'],
      ['init', '--yes', '--key', 'WEB'],
      ['add', 'Magic sign-in links', '--priority', 'p1', '--points', '3', '--labels', 'auth'],
      ['add', 'Expire unused links after a day', '--points', '2'],
      ['add', 'Rate-limit link requests'],
      ['list'],
      ['list', 'label:auth'],
      ['board'],
      ['show', '1'],
      ['search', 'links'],
      ['status'],
      [],
      ['next', ...AGENT],
      ['link', '2', 'depends_on', '1'],
      ['unlink', '2', 'depends_on', '1'],
      ['edit', '3', '--priority', 'p3'],
      ['assign', '3', 'grace'],
      ['rank', '2', '--position', 'top'],
      ['sprint', 'create', 'Sign-in'],
      ['sprint', 'start', 'S1'],
      ['sprint', 'show'],
      ['sprint', 'list'],
      ['claim', '1', ...AGENT],
      ['comment', '1', 'Tokens are stored hashed.', ...AGENT],
      ['checkpoint', '1', 'Token table and the send endpoint are done.', ...AGENT],
      ['block', '1', 'Reuse is unclear', '--question', 'Should a link work twice?', ...AGENT],
      ['inbox'],
      ['answer', '1', 'No, once.'],
      ['config', 'checks', JSON.stringify([{ name: 'test', run: passing }])],
      ['trust', '--yes'],
      ['verify', '1', ...AGENT],
      ['complete', '1', 'Links sign in once and expire.', ...AGENT],
      ['approve', '1'],
      ['standup'],
      ['log'],
      ['log', '1'],
      ['view', 'save', 'auth', 'label:auth'],
      ['view', 'list'],
      ['view', 'delete', 'auth'],
      ['release', 'create', 'v0.1', 'First cut'],
      ['release', 'list'],
      ['archive', '3'],
      ['restore', '3'],
      ['undo'],
      ['doctor'],
      ['doctor', '--fix'],
      ['migrate'],
      ['config'],
      ['completion', 'zsh'],
      ['list', '--json'],
    ]) {
      const result = await s.clara(args);
      expect(result.code, `clara ${args.join(' ')}: ${result.err}`).toBe(0);
    }
    expect(attempts).toEqual([]);
  });

  it("sends nothing to a board's webhooks that nobody here has trusted (D8, D14)", async () => {
    const s = cliSession({ git: true });
    const env = { HOOK: 'https://hooks.example.com/services/T/B/secret' };
    const notify = [
      { on: ['created', 'claimed', 'blocked', 'commented'], webhook: 'env:HOOK', format: 'slack' },
      { on: ['created', 'in_review'], webhook: env.HOOK, format: 'discord' },
    ];
    for (const args of [
      ['init', '--yes', '--key', 'WEB'],
      ['config', 'notify', JSON.stringify(notify)],
      ['add', 'Magic sign-in links'],
      ['claim', '1', ...AGENT],
      ['comment', '1', 'Tokens are stored hashed.', ...AGENT],
      ['block', '1', 'Reuse is unclear', '--question', 'Should a link work twice?', ...AGENT],
      ['trust'],
    ]) {
      const result = await s.clara(args, { env });
      expect(result.code, `clara ${args.join(' ')}: ${result.err}`).toBe(0);
      // Setting it says back what the person typed; nothing after names the address.
      if (args[0] !== 'config') expect(result.out + result.err).not.toContain('secret');
    }
    expect(attempts).toEqual([]);
  });
});

describe('what the source can reach (D15)', () => {
  it('loads none of the modules that talk to the network', () => {
    const files = source();
    expect(files.length).toBeGreaterThan(50);
    const NETWORK =
      /['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns|inspector)(?:\/[a-z]+)?['"]/;
    for (const path of files) {
      const body = text(path);
      // A type import is gone before the code runs: `server/` names Node's address type.
      const loads = body
        .split('\n')
        .filter((item) => /\bimport\b|\brequire\(/.test(item) && !/^import type\b/.test(item));
      for (const line of loads) {
        expect(line, path).not.toMatch(NETWORK);
      }
      // The browser's ways out, in case code meant for a page lands here. A method named
      // fetch, like Hono's `app.fetch(request)`, hands a request to a handler in this process
      // and reaches nothing; `fetch(` alone, or `globalThis.fetch`, is the network.
      expect(body, path).not.toMatch(
        /(?<![.\w])fetch\(|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b|sendBeacon/,
      );
    }
  });

  it('reaches the network only from the hosted board, to GitHub, and the webhooks a board names', () => {
    // The hosted board keeps the board in a repository through GitHub's API (M8): the GitHub
    // storage adapter and the hosted server hold the network, and each is handed it by
    // whoever runs the hosted board. The CLI and MCP reach it in one file, cli/notify.ts, and
    // only to post to the webhooks a board's `notify` names once a person trusted them (D14).
    const reaching = source().filter((path) => /\bglobalThis\.fetch\b/.test(text(path)));
    const webhooks = join('cli', 'notify.ts');
    expect(reaching.sort()).toEqual([
      webhooks,
      join('library', 'storage', 'github.ts'),
      join('server', 'hosted.ts'),
      // Organization mode reaches only the configured GitHub OAuth and data API;
      // the identity adapter receives an injected request function.
      join('server', 'organization-hosted.ts'),
    ]);
    const code = (path: string) =>
      text(path)
        .split('\n')
        .filter((line) => !/^\s*(?:\*|\/\/|\/\*\*)/.test(line))
        .join('\n');
    // The webhooks' file knows no address of its own: every one it posts to is the board's.
    expect(code(webhooks)).not.toMatch(/['"`]https?:\/\//);
    expect(text(webhooks)).toMatch(/trustStore\(options\.home\)/);
    for (const path of reaching.filter((item) => item !== webhooks)) {
      const addresses = [...code(path).matchAll(/['"`](https?:\/\/[^'"`/\s]+)/g)].map(
        (match) => match[1],
      );
      expect(addresses.length, path).toBeGreaterThan(0);
      for (const address of addresses) {
        expect(['https://api.github.com', 'https://github.com'], path).toContain(address);
      }
    }
    // Nothing the CLI or the MCP server loads can reach them, not even through the SDK's
    // index, which exports the adapter: a local board never asks GitHub.
    const loaders = source().filter(
      (path) =>
        (path.startsWith(`cli${sep}`) || path.startsWith(`mcp${sep}`)) &&
        /from '[^']*(?:storage\/github|\/hosted(?:-entry)?|library\/index)\.js'/.test(text(path)),
    );
    expect(loaders).toEqual([]);
  });

  it('starts programs from sixteen places only, each for a reason a person chose', () => {
    // git answers questions about the checkout (repo.ts), and makes and removes the worktrees
    // runs work in, under CLARA_HOME, through one runner (exec.ts); the editor is VISUAL or EDITOR; the browser
    // opens only on `clara serve --open`; checks are the board's own commands, run only once
    // trusted (commands.test.ts); an agent CLI the person installed is asked its version and
    // whether it is signed in (probe.ts), and nothing else; the board's router command runs
    // only once trusted, like the checks (route.ts); a dispatched run starts the agent CLI a
    // person installed, in the run's worktree (call.ts, the one place an agent is called); approving work opens its pull
    // request with the `gh` the person installed and signed in to (land.ts); and on Windows,
    // `taskkill` stops a process Clara started, with everything it started (process.ts). And
    // `clara demo`, which a person runs, makes its own repository in a temporary folder
    // (demo.ts), where its scripted agent commits and talks to Clara's own MCP server, the one
    // the run's adapter names (demo-agent.ts). `clara start` in a terminal opens Claude Code
    // there, for the person sitting at it (chat.ts, D-158); a pull request's state is asked of,
    // and an approved one merged with, the person's own `gh` (gh.ts, D-162); and the board's
    // Start button has Terminal run that same `clara start`, with checked words only
    // (terminal.ts, D-159).
    const starters = source().filter((path) => /['"]node:child_process['"]/.test(text(path)));
    expect(starters.sort()).toEqual([
      join('cli', 'chat.ts'),
      join('cli', 'custom.ts'),
      join('cli', 'demo-agent.ts'),
      join('cli', 'run.ts'),
      join('cli', 'serve.ts'),
      join('library', 'conductor', 'call.ts'),
      join('library', 'conductor', 'demo.ts'),
      join('library', 'conductor', 'gates.ts'),
      join('library', 'conductor', 'gh.ts'),
      join('library', 'conductor', 'land.ts'),
      join('library', 'conductor', 'probe.ts'),
      join('library', 'conductor', 'process.ts'),
      join('library', 'conductor', 'route.ts'),
      join('library', 'conductor', 'terminal.ts'),
      join('library', 'git', 'exec.ts'),
      join('library', 'git', 'repo.ts'),
    ]);
  });

  it('asks git only about the checkout, and reaches a remote only to land approved work or sync the board', () => {
    const LOCAL = new Set([
      'rev-parse',
      'symbolic-ref',
      'status',
      'config',
      // The worktrees of runs: made, listed and removed, with their branches.
      'worktree',
      'show-ref',
      'branch',
      'rev-list',
      // What a review shows of a branch, and the merge that lands it (branch.ts).
      'diff',
      'merge-tree',
      'merge',
      // An approved ticket merged into its epic's branch without a checkout (D-179): a commit
      // object written and the branch moved to it, both in this repository only.
      'commit-tree',
      'update-ref',
      'remote',
      // Which files git tracks, for `clara scan` (repo.ts).
      'ls-files',
    ]);
    const worktree = text(join('library', 'git', 'worktree.ts'));
    const branch = text(join('library', 'git', 'branch.ts'));
    const named = (source: string) =>
      [...source.matchAll(/\bgit\(\s*root,\s*\[\s*'([a-z-]+)'/g)].map((match) => match[1]);
    const asked = [
      // The command, after any of git's own options such as `--literal-pathspecs`.
      ...[
        ...text(join('library', 'git', 'repo.ts')).matchAll(
          /git\(cwd, \[\s*(?:'--[a-z-]+',\s*)*'([a-z-]+)'/g,
        ),
      ].map((match) => match[1]),
      ...named(worktree),
      ...named(branch).filter((command) => command !== 'push'),
      ...[...text(join('cli', 'run.ts')).matchAll(/'git',\s*\[\s*'([a-z-]+)'/g)].map(
        (match) => match[1],
      ),
    ] as string[];
    expect(asked.length).toBeGreaterThanOrEqual(20);
    for (const command of asked) expect(LOCAL, command).toContain(command);
    // Every call in worktree.ts and branch.ts names its command in place, so none escapes.
    for (const file of [worktree, branch]) {
      expect(file.match(/\bgit\(\s*root,/g)?.length).toBe(named(file).length);
    }
    // One push, in one function, called from landing only.
    expect(named(branch).filter((command) => command === 'push')).toHaveLength(1);
    const pushers = source().filter((path) => /\bpushBranch\(/.test(text(path)));
    expect(pushers.sort()).toEqual([
      join('library', 'conductor', 'land.ts'),
      join('library', 'git', 'branch.ts'),
    ]);
    // Demo 1 makes its repository in a temporary folder (demo.ts), and its scripted agent
    // commits in its run's worktree and reads the change as a reviewer (demo-agent.ts): each
    // starts git in one place, names its command in place but for the reviewer's read, which
    // is `show` or `diff`, and neither reaches a remote.
    const demo = text(join('library', 'conductor', 'demo.ts'));
    const scripted = text(join('cli', 'demo-agent.ts'));
    const demoAsked = [...demo.matchAll(/\bgit\(root, '([a-z-]+)'/g)].map((match) => match[1]);
    const agentAsked = [...scripted.matchAll(/\bgit\(\[\s*'([a-z-]+)'/g)].map((match) => match[1]);
    expect(new Set(demoAsked)).toEqual(new Set(['init', 'config', 'add', 'commit']));
    expect(new Set(agentAsked)).toEqual(new Set(['add', 'commit']));
    // Every call but the function itself (and, in the agent, the reviewer's read) named above.
    expect(demo.match(/\bgit\(/g)?.length).toBe(demoAsked.length + 1);
    expect(scripted.match(/\bgit\(/g)?.length).toBe(agentAsked.length + 2);
    expect(scripted).toMatch(
      /range === undefined \? \['show', '--stat', '--format=', 'HEAD'\] : \['diff', '--stat', range\]/,
    );
    for (const file of [demo, scripted]) {
      expect(file.match(/execFileSync\('git'/g)).toHaveLength(1);
      expect(file).not.toMatch(/'push'|'fetch'|'pull'|'clone'|'remote'/);
    }
    // And git itself is started from these files only: exec.ts runs what the others name.
    const starting = [
      join('git', 'repo.ts'),
      join('git', 'exec.ts'),
      join('cli', 'run.ts'),
      join('conductor', 'demo.ts'),
      join('cli', 'demo-agent.ts'),
    ];
    for (const path of source()) {
      if (starting.some((end) => path.endsWith(end))) continue;
      expect(text(path), path).not.toMatch(/(?:execFile|spawn|exec)(?:Sync)?\(\s*['"]git['"]/);
    }
    // The runner runs only what the files checked here name.
    const runners = source().filter((path) =>
      /from '\.\/exec\.js'|git\/exec\.js'/.test(text(path)),
    );
    const syncing = [
      join('cli', 'github', 'sync.ts'),
      join('cli', 'github', 'work.ts'),
      join('cli', 'hooks.ts'),
      join('cli', 'sync.ts'),
      join('library', 'git', 'history.ts'),
    ];
    // The work mode's two jobs (D-137): the agents' job bundles its work, and the land job,
    // which runs no agent, takes it from the bundle and pushes.
    const handoff = join('cli', 'github', 'handoff.ts');
    const land = join('cli', 'github', 'land.ts');
    // A private board (brain.private) asks git what it tracks and what it ignores, and no more.
    const keptHere = join('cli', 'private.ts');
    expect(runners.sort()).toEqual(
      [
        join('library', 'git', 'branch.ts'),
        join('library', 'git', 'worktree.ts'),
        ...syncing,
        handoff,
        land,
        keptHere,
      ].sort(),
    );
    // Linking and merge means done (D12): reading the history, committing the board, and the
    // Action's sync taking back its own refused commit. Every call names its command in place,
    // but for sync.ts's one wrapper, and the remote is reached only by sync.ts's one pull and one
    // push, which run when a person or the Action asks for them.
    const SYNC_LOCAL = new Set([
      ...LOCAL,
      'log',
      'merge-base',
      'for-each-ref',
      'add',
      'commit',
      'reset',
    ]);
    const syncCalled = (source: string) =>
      [...source.matchAll(/\b(?:runGit|git)\(\s*root,\s*\[\s*'([a-z-]+)'/g)].map(
        (match) => match[1] as string,
      );
    for (const path of syncing) {
      const file = text(path);
      const called = syncCalled(file);
      const wrapper = path === join('cli', 'sync.ts') ? 2 : 0;
      expect(file.match(/\b(?:runGit|git)\(/g)?.length, path).toBe(called.length + wrapper);
      const remote = called.filter((command) => command === 'pull' || command === 'push');
      expect(remote, path).toEqual(path === join('cli', 'sync.ts') ? ['pull', 'push'] : []);
      for (const command of called.filter((each) => each !== 'pull' && each !== 'push')) {
        expect(SYNC_LOCAL, `${path}: ${command}`).toContain(command);
      }
    }
    // The private board reads two local answers, named in place, and reaches no remote.
    expect(syncCalled(text(keptHere)).sort()).toEqual(['check-ignore', 'ls-files']);
    expect(text(keptHere).match(/\brunGit\(/g)?.length).toBe(2);
    // The handoff names commits and bundles them into a file, and reaches no remote.
    expect(new Set(syncCalled(text(handoff)))).toEqual(new Set(['update-ref', 'bundle']));
    expect(text(handoff).match(/\brunGit\(/g)?.length).toBe(syncCalled(text(handoff)).length);
    // The land job names every command in place. It reaches the remote by one fetch of the base
    // branch and two pushes, the board to the base branch or to a branch of its own; its other
    // fetch reads the bundle, a file. Each branch is pushed by pushBranch, through landing.
    const landing = text(land);
    const landCalled = syncCalled(landing);
    expect(landing.match(/\brunGit\(/g)?.length).toBe(landCalled.length);
    expect(landCalled.filter((command) => command === 'push')).toHaveLength(2);
    expect(landCalled.filter((command) => command === 'fetch')).toHaveLength(2);
    expect(landing).toMatch(
      /'fetch',\s*'--quiet',\s*'--no-tags',\s*'--no-write-fetch-head',\s*bundle,/,
    );
    expect(landing.match(/\bREMOTE\b/g)?.length).toBe(4);
    for (const command of landCalled) {
      expect(
        new Set([...SYNC_LOCAL, 'restore', 'check-ref-format', 'rebase', 'fetch', 'push']),
        `${land}: ${command}`,
      ).toContain(command);
    }
    expect(text(join('cli', 'sync.ts'))).toMatch(
      /function git\(\s*root: string,\s*args: readonly string\[\],[\s\S]*?return runGit\(root, args,/,
    );
  });
});
