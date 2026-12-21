/**
 * The board in a GitHub repository, read and written through GitHub's API (D13). It is the
 * same set of files as on disk, in the board's folder (`.clara` by default) on one branch.
 *
 * - The board's version is the branch's commit. Each commit Clara makes is one git commit
 *   touching all its files, made with the Git Data API: the blobs, one tree on top of the
 *   branch's, one commit, and the branch moved to it only as a fast-forward. Two commits racing
 *   from the same version cannot both move the branch, so one is refused, which replaces the
 *   lock file of the disk adapter. A commit with no expected version re-reads the branch and
 *   tries again, up to five times; the operations engine re-runs the rules on top of that.
 * - A file's tag is its blob's hash. Commits, trees and blobs never change once written, so
 *   they are kept by hash; the branch is asked for with its last ETag, and GitHub answers an
 *   unchanged one with 304, which costs no quota.
 * - It runs anywhere `fetch` does: on a server with the signed-in person's token, and in a
 *   browser in direct mode with the token they pasted. The token is sent in a header only,
 *   never in a URL, and never put in an error.
 */
import { fail } from '../errors.js';
import { assertSafePath, assertSafePrefix, isSafePath, isUnder } from './paths.js';
import type {
  Change,
  CommitResult,
  Storage,
  StorageChangeEvent,
  StorageEntry,
  StorageFile,
} from './types.js';

export const GITHUB_API = 'https://api.github.com';
const ATTEMPTS = 5;
/** Objects kept by hash per cache: a board of thousands of tickets, and no more. */
const CACHE_LIMIT = 20_000;

/** Kept between requests and handles: objects by hash, and the branch's last answer. */
export interface GitHubCache {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

/** A cache in memory that forgets the oldest entries past its limit. */
export function gitHubCache(limit = CACHE_LIMIT): GitHubCache {
  const entries = new Map<string, unknown>();
  return {
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > limit) entries.delete(entries.keys().next().value as string);
    },
  };
}

export interface GitHubStorageOptions {
  /** `owner/name`. */
  repo: string;
  /** The branch holding the board. */
  branch: string;
  /** The board's folder in the repository. */
  path?: string;
  /** Who reads and writes. Without one, only a public repository can be read. */
  token?: string;
  /** GitHub's API, or GitHub Enterprise's. */
  api?: string;
  fetch?: typeof fetch;
  cache?: GitHubCache;
  /** How often a watcher asks GitHub whether the branch moved, in milliseconds. */
  poll?: number;
  /**
   * How long an answer about the branch is trusted without asking again, in milliseconds.
   * For reading with no token: GitHub counts every call made without one, a `304` too,
   * against one small allowance for the whole host.
   */
  fresh?: number;
  /** The time now, in milliseconds; for `fresh`. */
  now?: () => number;
  /**
   * The token's account may read the repository but not push to it, as GitHub said at sign-in.
   * Writes are refused with that reason, before GitHub is asked.
   */
  reader?: boolean;
}

export interface GitHubStorage extends Storage {
  readonly repo: string;
  readonly branch: string;
  /** The board's folder in the repository. */
  readonly folder: string;
  /** Internal immutable read view for an already authorized commit. Never expose SHA selection to callers. */
  pin(version: string): Storage;
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^(?!\/|.*(?:\/\/|\/\.|\.\.|@\{|\.lock(?:\/|$)))[A-Za-z0-9._/-]{1,250}(?<![/.])$/;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Whether a repository is named as `owner/name`. */
export function isRepoName(repo: string): boolean {
  return REPO.test(repo) && !repo.endsWith('.git') && !repo.split('/')[1]?.startsWith('.');
}

/** Whether a branch name is one Clara will send to GitHub. */
export function isBranchName(branch: string): boolean {
  return BRANCH.test(branch);
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

interface Snapshot {
  commit: string;
  /** The repository's whole tree at this commit. */
  root: string;
  /** Every file of the board, by its path in the board. */
  files: Map<string, string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function conflict(message: string): never {
  throw fail(
    'CONFLICT',
    message,
    'The board changed while this was running. Read it again and retry.',
  );
}

/** What GitHub's refusal means, in words, without the token or anything it sent. */
export function gitHubRefusal(response: Response, what: string, repo: string): Error {
  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  const retry = Number(response.headers.get('retry-after'));
  if (response.status === 429 || (response.status === 403 && (remaining === '0' || retry > 0))) {
    const when =
      remaining === '0' && Number.isFinite(reset) && reset > 0
        ? `at ${new Date(reset * 1000).toISOString().slice(11, 16)} UTC`
        : retry > 0
          ? `in ${Math.ceil(retry / 60)} minute${retry > 60 ? 's' : ''}`
          : 'in a few minutes';
    return fail(
      'RATE_LIMITED',
      `GitHub is limiting how often this token can ask, and said to wait (${what}).`,
      `It lets this token ask again ${when}. Clara asks less when the board has not changed; a board read by many people at once uses each person's own quota.`,
    );
  }
  if (response.status === 401) {
    return fail(
      'NOT_SIGNED_IN',
      'GitHub did not accept the token: it has expired or been revoked.',
      'Sign in again, or make a new token.',
    );
  }
  if (response.status === 403 || response.status === 404) {
    return fail(
      'NO_ACCESS',
      `GitHub did not let this token ${what} in ${repo}: the repository does not exist, or the token cannot reach it.`,
      'Check the repository and the branch, and that the token has access to the repository with Contents read (and write, to change the board).',
    );
  }
  return fail(
    'STORAGE_ERROR',
    `GitHub answered ${response.status} when asked to ${what} in ${repo}.`,
    'GitHub may be having trouble (githubstatus.com). Try again in a moment.',
  );
}

/** Builds storage on the board in `repo`, on `branch`, through GitHub's API. */
export function gitHubStorage(options: GitHubStorageOptions): GitHubStorage {
  const { repo, branch, token } = options;
  if (!isRepoName(repo)) {
    throw fail(
      'INVALID_INPUT',
      `"${repo.slice(0, 120)}" is not a repository.`,
      'Name it as owner/name.',
    );
  }
  if (!isBranchName(branch)) {
    throw fail(
      'INVALID_INPUT',
      `"${branch.slice(0, 120)}" is not a branch Clara can use.`,
      'Name a branch such as main.',
    );
  }
  const folder = (options.path ?? '.clara').replace(/^\/+|\/+$/g, '');
  if (folder !== '' && !folder.split('/').every((segment) => isSafePath(segment))) {
    throw fail(
      'INVALID_PATH',
      `"${folder.slice(0, 120)}" is not a folder in the repository.`,
      'Name it as a relative path, such as .clara.',
    );
  }
  const api = (options.api ?? GITHUB_API).replace(/\/+$/, '');
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  const cache = options.cache ?? gitHubCache();
  const base = `${api}/repos/${repo}`;
  const refRoute = `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
  const listeners = new Set<(event: StorageChangeEvent) => void>();
  let head: string | undefined;
  let asking: Promise<string> | undefined;

  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(token !== undefined && token !== '' && { authorization: `Bearer ${token}` }),
    ...extra,
  });

  const call = async (
    method: string,
    route: string,
    what: string,
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await request(`${base}${route}`, {
        method,
        headers: headers({
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...extra,
        }),
        ...(body !== undefined && { body: JSON.stringify(body) }),
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      throw fail(
        'STORAGE_ERROR',
        `Clara could not reach GitHub to ${what} in ${repo}.`,
        'Check the connection and try again.',
      );
    }
    return response;
  };

  const json = async <T>(response: Response, what: string): Promise<T> => {
    if (!response.ok) throw gitHubRefusal(response, what, repo);
    return (await response.json()) as T;
  };

  const clock = options.now ?? Date.now;

  /** The branch's commit now, asked with the ETag of the last answer. */
  const fetchHead = async (trustRecent = true): Promise<string> => {
    const key = `ref:${repo}:${branch}`;
    const known = cache.get(key) as { etag: string; sha: string; at?: number } | undefined;
    if (
      trustRecent &&
      options.fresh !== undefined &&
      known?.at !== undefined &&
      clock() - known.at < options.fresh
    ) {
      return known.sha;
    }
    const response = await call('GET', refRoute, 'read the branch', undefined, {
      ...(known !== undefined && { 'if-none-match': known.etag }),
    });
    if (response.status === 304 && known !== undefined) {
      cache.set(key, { ...known, at: clock() });
      return known.sha;
    }
    if (response.status === 404 || response.status === 409) {
      // 409: an empty repository. 404: no such branch, or no such repository for this token.
      const found = await call('GET', '', 'read the repository');
      if (!found.ok) throw gitHubRefusal(found, 'read the repository', repo);
      throw fail(
        'NO_BOARD',
        `${repo} has no branch ${branch}.`,
        'Name the branch that holds the board (CLARA_BRANCH), or push one.',
      );
    }
    const ref = await json<{ object?: { sha?: string; type?: string } }>(
      response,
      'read the branch',
    );
    const sha = ref.object?.sha;
    if (typeof sha !== 'string' || !SHA.test(sha) || ref.object?.type !== 'commit') {
      throw fail(
        'STORAGE_ERROR',
        `GitHub gave ${branch} in ${repo} as something other than a commit.`,
        'Check that it is a branch, not a tag.',
      );
    }
    const etag = response.headers.get('etag');
    if (etag !== null) cache.set(key, { etag, sha, at: clock() });
    return sha;
  };

  /** The branch's commit, asked once for every call made at the same moment. */
  const current = async (): Promise<string> => {
    asking ??= fetchHead().finally(() => {
      asking = undefined;
    });
    const sha = await asking;
    if (head !== undefined && head !== sha) {
      head = sha;
      for (const listener of listeners) listener({ paths: [] });
    }
    head = sha;
    return sha;
  };

  const tree = async (sha: string, recursive: boolean): Promise<TreeEntry[]> => {
    const key = `tree:${repo}:${sha}:${recursive ? 'r' : ''}`;
    const known = cache.get(key) as TreeEntry[] | undefined;
    if (known !== undefined) return known;
    const answer = await json<{ tree?: TreeEntry[]; truncated?: boolean }>(
      await call('GET', `/git/trees/${sha}${recursive ? '?recursive=1' : ''}`, 'read the board'),
      'read the board',
    );
    if (answer.truncated === true) {
      throw fail(
        'STORAGE_ERROR',
        `The board in ${repo} has more files than GitHub gives in one answer.`,
        'Archive done tickets (`clara archive`) to make it smaller.',
      );
    }
    const entries = answer.tree ?? [];
    cache.set(key, entries);
    return entries;
  };

  const snapshot = async (commit: string): Promise<Snapshot> => {
    const key = `snap:${repo}:${folder}:${commit}`;
    const known = cache.get(key) as Snapshot | undefined;
    if (known !== undefined) return known;
    const made = await json<{ tree?: { sha?: string } }>(
      await call('GET', `/git/commits/${commit}`, 'read the board'),
      'read the board',
    );
    const root = made.tree?.sha;
    if (typeof root !== 'string' || !SHA.test(root)) {
      throw fail('STORAGE_ERROR', `GitHub gave a commit of ${repo} with no tree.`, 'Try again.');
    }
    const files = new Map<string, string>();
    let at: string | undefined = root;
    for (const segment of folder === '' ? [] : folder.split('/')) {
      const found: TreeEntry | undefined = (await tree(at, false)).find(
        (entry) => entry.path === segment && entry.type === 'tree',
      );
      at = found?.sha;
      if (at === undefined) break;
    }
    if (at !== undefined) {
      for (const entry of await tree(at, true)) {
        // Plain files only: a link or a submodule is not part of a board.
        if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755')) continue;
        if (!isSafePath(entry.path)) continue;
        files.set(entry.path, entry.sha);
      }
    }
    const shot = { commit, root, files };
    cache.set(key, shot);
    return shot;
  };

  const blob = async (sha: string): Promise<Uint8Array> => {
    const key = `blob:${repo}:${sha}`;
    const known = cache.get(key) as Uint8Array | undefined;
    if (known !== undefined) return known;
    const answer = await json<{ content?: string; encoding?: string }>(
      await call('GET', `/git/blobs/${sha}`, 'read a file'),
      'read a file',
    );
    if (answer.encoding !== 'base64' || typeof answer.content !== 'string') {
      throw fail(
        'STORAGE_ERROR',
        `GitHub gave a file of ${repo} in a form Clara cannot read.`,
        'Try again.',
      );
    }
    const bytes = fromBase64(answer.content);
    cache.set(key, bytes);
    return bytes;
  };

  const now = async () => snapshot(await current());
  const repoPath = (path: string) => (folder === '' ? path : `${folder}/${path}`);

  const notify = () => {
    for (const listener of listeners) listener({ paths: [] });
  };

  /** Writes the changes on top of `snap` and moves the branch; false when it moved first. */
  const attempt = async (
    snap: Snapshot,
    changes: Change[],
    message: string,
  ): Promise<string | false | undefined> => {
    for (const change of changes) {
      if (change.type === 'append' || change.ifTag === undefined) continue;
      if ((snap.files.get(change.path) ?? null) !== change.ifTag) {
        conflict(`"${change.path}" changed since it was read.`);
      }
    }
    const entries: {
      path: string;
      mode: '100644';
      type: 'blob';
      sha?: string | null;
      content?: string;
    }[] = [];
    for (const change of changes) {
      const path = repoPath(change.path);
      if (change.type === 'delete') {
        if (snap.files.has(change.path))
          entries.push({ path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      let bytes: Uint8Array;
      if (change.type === 'write') {
        bytes =
          typeof change.content === 'string' ? encoder.encode(change.content) : change.content;
      } else {
        const sha = snap.files.get(change.path);
        const before = sha === undefined ? new Uint8Array(0) : await blob(sha);
        const newline = before.length > 0 && before[before.length - 1] !== 0x0a;
        const added = encoder.encode(`${newline ? '\n' : ''}${change.content}`);
        bytes = new Uint8Array(before.length + added.length);
        bytes.set(before);
        bytes.set(added, before.length);
      }
      const made = await json<{ sha?: string }>(
        await call('POST', '/git/blobs', 'write a file', {
          content: toBase64(bytes),
          encoding: 'base64',
        }),
        'write a file',
      );
      if (typeof made.sha !== 'string' || !SHA.test(made.sha)) {
        throw fail(
          'STORAGE_ERROR',
          `GitHub did not say where it kept a file in ${repo}.`,
          'Try again.',
        );
      }
      cache.set(`blob:${repo}:${made.sha}`, bytes.slice());
      entries.push({ path, mode: '100644', type: 'blob', sha: made.sha });
    }
    if (entries.length === 0) return undefined;
    const madeTree = await json<{ sha?: string }>(
      await call('POST', '/git/trees', 'write the board', { base_tree: snap.root, tree: entries }),
      'write the board',
    );
    const commit = await json<{ sha?: string }>(
      await call('POST', '/git/commits', 'commit the board', {
        message,
        tree: madeTree.sha,
        parents: [snap.commit],
      }),
      'commit the board',
    );
    if (typeof commit.sha !== 'string' || !SHA.test(commit.sha)) {
      throw fail(
        'STORAGE_ERROR',
        `GitHub did not say which commit it made in ${repo}.`,
        'Try again.',
      );
    }
    const moved = await call(
      'PATCH',
      refRoute.replace('/git/ref/', '/git/refs/'),
      'move the branch',
      {
        sha: commit.sha,
        force: false,
      },
    );
    if (moved.status === 422 || moved.status === 409) {
      // GitHub refuses a move that is not a fast-forward with 422: someone committed first.
      // It answers the same to a branch that protection or a ruleset keeps from this token,
      // and then the branch has not moved, so trying again could never work.
      if ((await fetchHead(false)) !== snap.commit) return false;
      throw fail(
        'NO_ACCESS',
        `GitHub would not move ${branch} in ${repo}: the branch is protected, or a rule keeps this token from pushing to it.`,
        'Let this account push to the branch, or keep the board on a branch of its own (CLARA_BRANCH).',
      );
    }
    if (!moved.ok) throw gitHubRefusal(moved, 'move the branch', repo);
    return commit.sha;
  };

  return {
    kind: 'github',
    repo,
    branch,
    folder,
    pin(version) {
      if (!SHA.test(version))
        throw fail('INVALID_INPUT', 'Invalid revision.', 'Refresh the board.');
      const pinned = () => snapshot(version);
      return {
        kind: 'github',
        version: async () => version,
        async read(path) {
          assertSafePath(path);
          const sha = (await pinned()).files.get(path);
          return sha === undefined
            ? null
            : { path, content: decoder.decode(await blob(sha)), tag: sha };
        },
        async readBytes(path) {
          assertSafePath(path);
          const sha = (await pinned()).files.get(path);
          return sha === undefined ? null : (await blob(sha)).slice();
        },
        async list(prefix) {
          const under = assertSafePrefix(prefix);
          return [...(await pinned()).files]
            .filter(([path]) => path !== under && isUnder(path, under))
            .map(([path, tag]) => ({ path, tag }))
            .sort((a, b) => a.path.localeCompare(b.path));
        },
        async commit() {
          throw fail('NO_ACCESS', 'Immutable read view.', 'Open a fresh transaction.');
        },
      };
    },

    async read(path): Promise<StorageFile | null> {
      assertSafePath(path);
      const sha = (await now()).files.get(path);
      if (sha === undefined) return null;
      return { path, content: decoder.decode(await blob(sha)), tag: sha };
    },

    async readBytes(path) {
      assertSafePath(path);
      const sha = (await now()).files.get(path);
      return sha === undefined ? null : (await blob(sha)).slice();
    },

    async list(prefix): Promise<StorageEntry[]> {
      const under = assertSafePrefix(prefix);
      const entries: StorageEntry[] = [];
      for (const [path, tag] of (await now()).files) {
        if (path !== under && isUnder(path, under)) entries.push({ path, tag });
      }
      return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
    },

    async version() {
      return current();
    },

    async commit(
      changes: Change[],
      message: string,
      expectedVersion?: string,
    ): Promise<CommitResult> {
      // With no token GitHub answers a write with a 404, which reads as "no such repository";
      // the truth is that nobody is signed in.
      if (token === undefined || token === '') {
        throw fail(
          'NOT_SIGNED_IN',
          'Sign in to change the board.',
          'Anyone may read this board; changing it needs a GitHub account that can write to the repository.',
        );
      }
      if (options.reader === true) {
        throw fail(
          'NO_ACCESS',
          `GitHub gives this account read access to ${repo}, so it can read the board but not change it.`,
          'Ask someone who looks after the repository for write access, then sign out and in again.',
        );
      }
      const seen = new Set<string>();
      for (const change of changes) {
        assertSafePath(change.path);
        if (seen.has(change.path)) {
          throw fail(
            'INVALID_INPUT',
            `The commit changes "${change.path}" more than once.`,
            'Merge the changes to one file into a single change.',
          );
        }
        seen.add(change.path);
      }
      for (let tries = 1; ; tries += 1) {
        const at = await fetchHead();
        if (changes.length === 0) return { version: at };
        if (expectedVersion !== undefined && expectedVersion !== at) {
          conflict(`The board is at ${at.slice(0, 7)}, not ${expectedVersion.slice(0, 7)}.`);
        }
        const made = await attempt(await snapshot(at), changes, message);
        if (made === undefined) return { version: at };
        if (made !== false) {
          head = made;
          notify();
          return { version: made };
        }
        if (expectedVersion !== undefined) conflict('Someone committed to the board first.');
        if (tries >= ATTEMPTS) {
          conflict(`The branch ${branch} kept moving: ${ATTEMPTS} commits were refused.`);
        }
      }
    },

    watch(listener) {
      listeners.add(listener);
      const timer = setInterval(() => {
        current().catch(() => undefined);
      }, options.poll ?? 15_000);
      return () => {
        clearInterval(timer);
        listeners.delete(listener);
      };
    },
  };
}
