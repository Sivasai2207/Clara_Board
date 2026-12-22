/**
 * The hosted board (D13): a team's board in its GitHub repository, in a browser, with no
 * database. It is `createApp` with GitHub behind it, on any host that runs a `fetch` handler,
 * such as Vercel (`api/index.mjs`).
 *
 * - Sign-in is GitHub's OAuth. The signed-in person's own token does every read and write, so
 *   what they can do is exactly what GitHub lets them do in the repository, and each commit is
 *   theirs. The token lives only in the session cookie: encrypted and authenticated with a key
 *   made from `CLARA_SECRET`, http-only, and sent only to this site. Nothing is kept on the
 *   server, so signing out is deleting the cookie, and changing `CLARA_SECRET` signs everyone
 *   out.
 * - `/api/mcp` serves Clara's tools over Streamable HTTP to an agent holding a GitHub token,
 *   checked with GitHub on every request; the agent acts with exactly that token's access.
 * - The page follows the board by asking GitHub whether the branch moved, with the branch's
 *   ETag, which costs no quota when it has not.
 * - It never runs an agent or a command: no `approve` that lands work, no checks, no hooks.
 */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { type Env, systemEnv } from '../library/env.js';
import { fail, isClaraError } from '../library/errors.js';
import { parseConfig } from '../library/format/config.js';
import { loadLog } from '../library/log/log.js';
import type { Session } from '../library/ops/engine.js';
import {
  type GitHubCache,
  gitHubCache,
  gitHubRefusal,
  gitHubStorage,
  isBranchName,
  isRepoName,
} from '../library/storage/github.js';
import {
  type Action,
  findProject,
  mutateCatalog,
  projectRoot,
  readCatalog,
  scopedStorage,
} from '../library/storage/workspace.js';
import { foldTime } from '../library/time/model.js';
import { createServer } from '../mcp/server.js';
import { createApp } from './app.js';
import type { Assets } from './assets.js';
import { isJson, isWrite, readBody, SECURITY_HEADERS, statusOf } from './http.js';
import { liveBoard } from './live.js';
import { organizationHostedApp } from './organization-hosted.js';
import type { OrgOptions } from './organization-identity.js';

export interface HostedOptions {
  /** `owner/name` of the repository holding the board (`CLARA_REPO`). */
  repo: string;
  workspace?: { owner: string };
  organization?: OrgOptions;
  /** The branch holding the board (`CLARA_BRANCH`). */
  branch: string;
  /** The board's folder in the repository (`CLARA_PATH`). */
  path: string;
  /** The GitHub OAuth app (or GitHub App) that people sign in through. */
  clientId: string;
  clientSecret: string;
  /** At least 32 characters of randomness (`CLARA_SECRET`): the key to every session cookie. */
  secret: string;
  /** Lets anyone read the board of a public repository without signing in (`CLARA_PUBLIC_READ`). */
  publicRead: boolean;
  /** The site's own address, such as https://board.example.com, when its Host is not to be trusted. */
  url?: string;
  /** The built web app. */
  assets?: Assets;
  /** GitHub's API and its website, for GitHub Enterprise and for tests. */
  api?: string;
  web?: string;
  fetch?: typeof fetch;
  env?: Env;
  /** How long a sign-in lasts, in seconds. GitHub's own user tokens last eight hours. */
  sessionSeconds?: number;
  /** How often an open page asks GitHub whether the board changed, in milliseconds. */
  pollMs?: number;
  /** How long one live stream lasts before the page is asked to connect again. */
  streamMs?: number;
  onBug?(error: unknown): void;
}

const SESSION_SECONDS = 8 * 60 * 60;
/** Under the 60 seconds vercel.json gives the function, so the stream ends before the host cuts it. */
const STREAM_MS = 50_000;
const STATE_SECONDS = 10 * 60;
/** Who an agent's token belongs to, remembered briefly so each call does not ask again. */
const WHO_SECONDS = 5 * 60;
/**
 * How long everyone reading without signing in trusts one look at the branch. GitHub allows
 * 60 calls an hour with no token, a `304` included, for the whole host; looking at most every
 * two minutes, shared by every guest, leaves most of them for reading what changed.
 */
const GUEST_FRESH_MS = 2 * 60 * 1000;

/** Reads the hosted app's settings from the environment, refusing any that are missing or wrong. */
export function hostedOptionsFromEnv(env: Record<string, string | undefined>): HostedOptions {
  const missing = ['CLARA_REPO', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'CLARA_SECRET'].filter(
    (name) => (env[name] ?? '') === '',
  );
  if (missing.length > 0) {
    throw fail(
      'INVALID_INPUT',
      `The hosted board needs ${missing.join(', ')} set.`,
      'Set them in the host’s environment variables; docs/HOSTED.md says what each is.',
    );
  }
  const repo = env.CLARA_REPO as string;
  const branch = env.CLARA_BRANCH || 'main';
  if (!isRepoName(repo)) {
    throw fail('INVALID_INPUT', 'CLARA_REPO is not a repository.', 'Name it as owner/name.');
  }
  if (!isBranchName(branch)) {
    throw fail(
      'INVALID_INPUT',
      'CLARA_BRANCH is not a branch name.',
      'Name a branch such as main.',
    );
  }
  const secret = env.CLARA_SECRET as string;
  if (secret.length < 32) {
    throw fail(
      'INVALID_INPUT',
      'CLARA_SECRET is shorter than 32 characters.',
      'Make one with `openssl rand -base64 32`.',
    );
  }
  const read = (env.CLARA_PUBLIC_READ ?? '').toLowerCase();
  const mode = env.CLARA_MODE || 'board';
  if (!['board', 'workspace', 'organization'].includes(mode))
    throw fail(
      'INVALID_INPUT',
      'CLARA_MODE must be board, workspace or organization.',
      'Check the hosting settings.',
    );
  const owner = env.CLARA_ALLOWED_GITHUB_USERS?.trim();
  const configuredOrigin = env.CLARA_URL?.replace(/\/+$/, '');
  let validOrigin = false;
  try {
    const url = new URL(configuredOrigin ?? '');
    validOrigin =
      url.protocol === 'https:' &&
      url.origin === configuredOrigin &&
      !url.username &&
      !url.password;
  } catch {
    /* invalid settings are refused below */
  }
  if (
    mode === 'workspace' &&
    (!owner ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) ||
      !validOrigin ||
      ['1', 'true', 'yes'].includes(read))
  ) {
    throw fail(
      'INVALID_INPUT',
      'Workspace mode requires one allowed GitHub login, an HTTPS CLARA_URL, and private access.',
      'Set CLARA_ALLOWED_GITHUB_USERS, CLARA_URL and CLARA_PUBLIC_READ=false.',
    );
  }
  if (
    (mode === 'workspace' || mode === 'organization') &&
    env.VERCEL_ENV &&
    env.VERCEL_ENV !== 'production' &&
    (!env.CLARA_PREVIEW_REPO ||
      env.CLARA_PREVIEW_REPO !== repo ||
      !repo.toLowerCase().endsWith('_test'))
  ) {
    throw fail(
      'INVALID_INPUT',
      'Preview workspace requires a separate _Test repository.',
      'Set CLARA_PREVIEW_REPO to the isolated test repo, never production.',
    );
  }
  if (
    mode === 'organization' &&
    (!validOrigin ||
      ['1', 'true', 'yes'].includes(read) ||
      !/^\d{1,20}$/.test(env.CLARA_OWNER_GITHUB_ID ?? '') ||
      !/^\d{1,20}$/.test(env.GITHUB_APP_ID ?? '') ||
      !/^\d{1,20}$/.test(env.GITHUB_APP_INSTALLATION_ID ?? '') ||
      !env.GITHUB_APP_PRIVATE_KEY ||
      !/^\d{1,16}$/.test(env.CLARA_REPO_ID ?? '') ||
      !Number.isSafeInteger(Number(env.CLARA_REPO_ID)) ||
      Number(env.CLARA_REPO_ID) <= 0)
  )
    throw fail(
      'INVALID_INPUT',
      'Organization mode needs HTTPS, private access, owner GitHub ID and GitHub App credentials.',
      'Review the v1.3 deployment guide.',
    );
  if (
    mode === 'organization' &&
    env.VERCEL_ENV &&
    env.VERCEL_ENV !== 'production' &&
    env.CLARA_PREVIEW_REPO_ID !== env.CLARA_REPO_ID
  )
    throw fail(
      'INVALID_INPUT',
      'Preview must use its separately verified repository ID.',
      'Set CLARA_PREVIEW_REPO_ID.',
    );
  return {
    repo,
    ...(mode === 'organization'
      ? {
          organization: {
            ownerGithubId: env.CLARA_OWNER_GITHUB_ID ?? '',
            repoId: env.CLARA_REPO_ID ?? '',
            appId: env.GITHUB_APP_ID ?? '',
            installationId: env.GITHUB_APP_INSTALLATION_ID ?? '',
            privateKey: env.GITHUB_APP_PRIVATE_KEY ?? '',
          },
        }
      : {}),
    ...(mode === 'workspace' && owner ? { workspace: { owner } } : {}),
    branch,
    path: env.CLARA_PATH || '.clara',
    clientId: env.GITHUB_CLIENT_ID as string,
    clientSecret: env.GITHUB_CLIENT_SECRET as string,
    secret,
    publicRead: read === '1' || read === 'true' || read === 'yes',
    ...(env.CLARA_URL ? { url: env.CLARA_URL.replace(/\/+$/, '') } : {}),
  };
}

// The cookie: AES-GCM, which encrypts and authenticates in one, under a key made from the
// secret. Its name is bound in as additional data, so one cookie cannot stand in for another.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unbase64url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

export interface Sealer {
  seal(name: string, value: unknown, seconds: number): Promise<string>;
  open<T>(name: string, sealed: string | undefined): Promise<T | undefined>;
}

export function sealer(secret: string, now: () => number = Date.now): Sealer {
  const key = crypto.subtle
    .digest('SHA-256', encoder.encode(`clara-session-v1\0${secret}`))
    .then((bytes) =>
      crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']),
    );
  return {
    async seal(name, value, seconds) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = encoder.encode(JSON.stringify({ v: value, e: now() + seconds * 1000 }));
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(name) },
          await key,
          body,
        ),
      );
      const out = new Uint8Array(iv.length + sealed.length);
      out.set(iv);
      out.set(sealed, iv.length);
      return base64url(out);
    },
    async open<T>(name: string, sealed: string | undefined): Promise<T | undefined> {
      if (sealed === undefined || sealed.length > 8192) return undefined;
      const bytes = unbase64url(sealed);
      if (bytes === undefined || bytes.length < 29) return undefined;
      try {
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(name) },
          await key,
          bytes.subarray(12),
        );
        const { v, e } = JSON.parse(decoder.decode(plain)) as { v: T; e: number };
        return typeof e === 'number' && e > now() ? v : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

function cookies(request: Request): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) found.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return found;
}

/** Whether the site is reached over https, as it always is but on this machine. */
function secureRequest(request: Request): boolean {
  return (
    new URL(request.url).protocol === 'https:' ||
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'
  );
}

/** `__Host-` binds a cookie to this exact site over https; plain http is only ever local. */
function cookieName(base: string, secure: boolean): string {
  return secure ? `__Host-${base}` : base;
}

function setCookie(name: string, value: string, seconds: number, secure: boolean): string {
  return [
    `${name}=${value}`,
    'Path=/',
    `Max-Age=${seconds}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

interface Signed {
  /** The person's GitHub token. */
  t: string;
  /** Their login. */
  l: string;
  /** Present, and `false`, when GitHub gave them read access to the repository but not write. */
  w?: false;
}

/** Hashes a token for a cache key, so no map in memory holds it in the clear. */
async function fingerprint(token: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

function page(title: string, lines: string[], status: number): Response {
  const escaped = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escaped(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${escaped(title)}</h1>${lines.map((line) => `<p>${escaped(line)}</p>`).join('')}<p><a href="/">Back to the board</a></p></body></html>`;
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** The hosted app: Clara's API and web app, GitHub sign-in, and MCP over HTTP. */
export function hostedApp(options: HostedOptions): Hono {
  if (options.organization) return organizationHostedApp(options);
  const api = (options.api ?? 'https://api.github.com').replace(/\/+$/, '');
  const web = (options.web ?? 'https://github.com').replace(/\/+$/, '');
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  const env = options.env ?? systemEnv();
  const seal = sealer(options.secret, () => env.clock.now().getTime());
  const sessionSeconds = options.sessionSeconds ?? SESSION_SECONDS;
  // Commits, trees and blobs never change, so everyone's requests share what was read; a
  // branch's last answer is kept per token, as GitHub answers each token for itself.
  const objects = gitHubCache();
  const who = new Map<string, { login: string; until: number }>();
  const guests = new WeakSet<Session>();
  const readers = new WeakSet<Session>();

  const storageFor = (
    token: string | undefined,
    cache: GitHubCache = objects,
    reader = false,
    path = options.path,
  ) =>
    gitHubStorage({
      repo: options.repo,
      branch: options.branch,
      path,
      api,
      fetch: request,
      cache,
      poll: options.pollMs ?? 15_000,
      ...(token === undefined
        ? { fresh: GUEST_FRESH_MS, now: () => env.clock.now().getTime() }
        : { token }),
      ...(reader && { reader }),
    });

  /** A cache that shares objects but keeps each token's branch ETag apart. */
  const cacheFor = (key: string): GitHubCache => ({
    get: (name) => objects.get(name.startsWith('ref:') ? `${key}:${name}` : name),
    set: (name, value) => objects.set(name.startsWith('ref:') ? `${key}:${name}` : name, value),
  });

  const sessionFor = (token: string | undefined, key: string, reader = false): Session => ({
    storage: storageFor(token, cacheFor(key), reader),
    env,
  });

  const signedIn = async (raw: Request): Promise<Signed | undefined> =>
    seal.open<Signed>(
      cookieName('clara', secureRequest(raw)),
      cookies(raw).get(cookieName('clara', secureRequest(raw))),
    );

  const caller = async (raw: Request) => {
    const signed = await signedIn(raw);
    if (signed !== undefined) {
      const reader = signed.w === false;
      const session = options.workspace
        ? await workspaceSession(signed.t, signed.l, raw.headers.get('x-clara-project'), reader)
        : sessionFor(signed.t, await fingerprint(signed.t), reader);
      if (reader || archivedSessions.has(session)) readers.add(session);
      return { session, actor: signed.l };
    }
    if (options.publicRead && !options.workspace) {
      // A reader who has not signed in reads with no token, as anyone may read a public
      // repository, and can change nothing: the storage refuses every write.
      const session = sessionFor(undefined, 'guest');
      guests.add(session);
      return { session, actor: 'guest' };
    }
    throw fail(
      'NOT_SIGNED_IN',
      'Sign in with GitHub to see this board.',
      'Its repository decides who can read it and who can change it.',
    );
  };

  /** Who a GitHub token belongs to, as GitHub says; refused when GitHub does not know it. */
  const login = async (token: string): Promise<string> => {
    const key = await fingerprint(token);
    const known = who.get(key);
    const now = env.clock.now().getTime();
    if (known !== undefined && known.until > now) return known.login;
    let answer: Response;
    try {
      answer = await request(`${api}/user`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
        },
        redirect: 'error',
      });
    } catch {
      throw fail(
        'STORAGE_ERROR',
        'Clara could not reach GitHub to check the token.',
        'Try again in a moment.',
      );
    }
    if (answer.status === 401) {
      throw fail(
        'NOT_SIGNED_IN',
        'GitHub does not accept this token.',
        'Make a fine-grained token for the board’s repository with Contents read and write, and send it as `Authorization: Bearer <token>`.',
      );
    }
    // Anything else (a rate limit, GitHub having trouble) says nothing about the token.
    if (!answer.ok) throw gitHubRefusal(answer, 'check whose token this is', options.repo);
    const { login: name } = (await answer.json()) as { login?: unknown };
    if (typeof name !== 'string' || name === '') {
      throw fail('STORAGE_ERROR', 'GitHub did not say whose token this is.', 'Try again.');
    }
    if (who.size > 1000) who.clear();
    who.set(key, { login: name, until: now + WHO_SECONDS * 1000 });
    return name;
  };

  /**
   * Whether GitHub lets this token's account push to the repository: `false` only when GitHub
   * says so. When GitHub does not answer, the board is not locked; GitHub still refuses a write
   * the account may not make.
   */
  const canPush = async (token: string): Promise<boolean> => {
    try {
      const answer = await request(`${api}/repos/${options.repo}`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
        },
        redirect: 'error',
      });
      if (!answer.ok) return true;
      const body = (await answer.json()) as { permissions?: { push?: unknown } };
      return body.permissions?.push !== false;
    } catch {
      return true;
    }
  };

  const archivedSessions = new WeakSet<Session>();
  const actuallyArchived = new WeakSet<Session>();
  const workspaceAccess = async (token: string, actor: string) => {
    if (!options.workspace || options.workspace.owner.toLowerCase() !== actor.toLowerCase())
      throw fail(
        'NO_ACCESS',
        'This account is not allowed in this workspace.',
        'Sign in using the configured owner account.',
      );
    // Verify the token and the repository's privacy/permissions on each incoming request.
    const identity = await login(token);
    if (identity.toLowerCase() !== actor.toLowerCase())
      throw fail('NO_ACCESS', 'Account mismatch.', 'Sign in again.');
    const answer = await request(`${api}/repos/${options.repo}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'error',
    });
    if (!answer.ok) throw gitHubRefusal(answer, 'check the workspace repository', options.repo);
    const info = (await answer.json()) as { private?: boolean; permissions?: { push?: boolean } };
    if (info.private !== true)
      throw fail(
        'NO_ACCESS',
        'The workspace repository must be private.',
        'Check its visibility before continuing.',
      );
    const key = await fingerprint(token);
    const reader = info.permissions?.push !== true;
    const root = storageFor(token, cacheFor(key), reader, '');
    if (await root.read('organization/manifest.json'))
      throw fail(
        'NO_ACCESS',
        'This data repository requires organization mode.',
        'Use the v1.3 organization deployment.',
      );
    const boardFor = (slug: string) => storageFor(token, cacheFor(key), reader, projectRoot(slug));
    return { reader, root, boardFor };
  };
  const workspaceSession = async (
    token: string,
    actor: string,
    slug: string | null,
    reader = false,
  ): Promise<Session> => {
    const access = await workspaceAccess(token, actor);
    if (!slug)
      throw fail('NO_BOARD', 'Select a project first.', 'Open the workspace project list.');
    const project = findProject(await readCatalog(access.root), slug);
    const boardStorage = access.boardFor(slug);
    const configFile = await boardStorage.read('config.json');
    if (!configFile)
      throw fail(
        'STORAGE_ERROR',
        'Project configuration missing.',
        'Check the repository and restore from backup.',
      );
    const config = parseConfig(configFile.content);
    if (config.key !== project.key || config.name !== project.name)
      throw fail(
        'CONFLICT',
        'Project catalog and configuration do not match.',
        'Refresh. If this persists, review the repository history.',
      );
    const session: Session = {
      storage: scopedStorage(access.root, boardStorage, project, reader || access.reader),
      env,
    };
    if (project.archived || access.reader || reader) archivedSessions.add(session);
    if (project.archived) actuallyArchived.add(session);
    return session;
  };
  const app = new Hono();

  // Every response, the sign-in pages and MCP included, carries the same headers as the board.
  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
  });

  /** The site's own origin, as the browser sees it. */
  const origin = (raw: Request) => {
    if (options.url !== undefined) return options.url;
    const host = raw.headers.get('host') ?? new URL(raw.url).host;
    return `${secureRequest(raw) ? 'https' : 'http'}://${host}`;
  };

  /**
   * Whether a write came from the board's own page. The cookie goes with any request to this
   * site, and SameSite=Lax still lets a top-level form post from elsewhere carry it, so a write
   * needs the browser's word, in Origin and Sec-Fetch-Site, that the page was this site's.
   */
  const fromOwnPage = (raw: Request) => {
    const said = raw.headers.get('origin');
    if (said === null || said.toLowerCase() !== origin(raw).toLowerCase()) return false;
    const site = raw.headers.get('sec-fetch-site');
    return site === null || site === 'same-origin';
  };

  const crossSite = (message: string, hint: string) =>
    new Response(JSON.stringify({ ok: false, error: { code: 'CROSS_SITE', message, hint } }), {
      status: 403,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });

  app.get('/api/auth/login', async (c) => {
    const secure = secureRequest(c.req.raw);
    const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
    const sealed = await seal.seal(cookieName('clara-state', secure), state, STATE_SECONDS);
    const to = new URL(`${web}/login/oauth/authorize`);
    to.searchParams.set('client_id', options.clientId);
    to.searchParams.set('redirect_uri', `${origin(c.req.raw)}/api/auth/callback`);
    to.searchParams.set('state', state);
    // An OAuth app needs `repo` to write a private repository; a GitHub App ignores it and
    // grants only what it was installed with.
    to.searchParams.set('scope', 'repo');
    to.searchParams.set('allow_signup', 'false');
    c.header(
      'set-cookie',
      setCookie(cookieName('clara-state', secure), sealed, STATE_SECONDS, secure),
    );
    c.header('cache-control', 'no-store');
    return c.redirect(to.href, 302);
  });

  app.get('/api/auth/callback', async (c) => {
    const secure = secureRequest(c.req.raw);
    const stateName = cookieName('clara-state', secure);
    const expected = await seal.open<string>(stateName, cookies(c.req.raw).get(stateName));
    const state = c.req.query('state');
    const code = c.req.query('code');
    c.header('set-cookie', setCookie(stateName, '', 0, secure));
    if (expected === undefined || state === undefined || state !== expected || code === undefined) {
      return page(
        'Sign-in did not finish',
        [
          'The sign-in came back without the details this browser started it with, or too late.',
          'Start it again from the board.',
        ],
        400,
      );
    }
    let token: string | undefined;
    try {
      const answer = await request(`${web}/login/oauth/access_token`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          code,
          redirect_uri: `${origin(c.req.raw)}/api/auth/callback`,
        }).toString(),
        redirect: 'error',
      });
      const body = (await answer.json()) as { access_token?: unknown };
      if (typeof body.access_token === 'string' && body.access_token !== '')
        token = body.access_token;
    } catch {
      token = undefined;
    }
    if (token === undefined) {
      return page(
        'Sign-in did not finish',
        ['GitHub did not accept the sign-in.', 'Start it again from the board.'],
        400,
      );
    }
    let name: string;
    let writes: boolean;
    try {
      name = await login(token);
      if (options.workspace) {
        const access = await workspaceAccess(token, name);
        await access.root.version();
        writes = !access.reader;
      } else {
        await storageFor(token, cacheFor(await fingerprint(token))).version();
        writes = await canPush(token);
      }
    } catch (error) {
      if (!isClaraError(error)) throw error;
      const reach = error.code === 'NO_ACCESS' || error.code === 'NO_BOARD';
      return page(
        reach ? 'This account cannot reach the board' : 'Sign-in did not finish',
        [
          reach
            ? options.workspace
              ? 'This GitHub account cannot access the configured private workspace.'
              : `GitHub does not let this account read ${options.repo}, or it has no branch ${options.branch}.`
            : error.message,
          reach
            ? 'Ask someone who looks after the repository to add you, then sign in again.'
            : error.hint,
        ],
        reach ? 403 : statusOf(error),
      );
    }
    const sealed = await seal.seal(
      cookieName('clara', secure),
      { t: token, l: name, ...(!writes && { w: false as const }) } satisfies Signed,
      sessionSeconds,
    );
    c.res.headers.append(
      'set-cookie',
      setCookie(cookieName('clara', secure), sealed, sessionSeconds, secure),
    );
    c.header('cache-control', 'no-store');
    return c.redirect('/', 302);
  });

  app.post('/api/auth/logout', (c) => {
    // Only the board's own page signs someone out.
    if (!fromOwnPage(c.req.raw)) {
      return crossSite('Only the board’s own page can sign out.', 'Use the button on the board.');
    }
    const secure = secureRequest(c.req.raw);
    c.header('set-cookie', setCookie(cookieName('clara', secure), '', 0, secure));
    c.header('cache-control', 'no-store');
    return c.redirect('/', 303);
  });

  // Unscoped workspace requests must never fall through to a default board.
  if (options.workspace) {
    const workspaceError = (error: unknown) => {
      if (isClaraError(error))
        return new Response(
          JSON.stringify({
            ok: false,
            error: { code: error.code, message: error.message, hint: error.hint },
          }),
          {
            status: statusOf(error),
            headers: {
              'content-type': 'application/json',
              'cache-control': 'no-store',
              'x-clara-workspace': '1',
            },
          },
        );
      options.onBug?.(error);
      return new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'STORAGE_ERROR',
            message: 'Workspace could not reach its storage.',
            hint: 'Retry shortly.',
          },
        }),
        {
          status: 503,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
            'x-clara-workspace': '1',
          },
        },
      );
    };
    app.on(['GET', 'POST'], '/api/workspace', async (c) => {
      try {
        const signed = await signedIn(c.req.raw);
        if (!signed)
          throw fail(
            'NOT_SIGNED_IN',
            'Sign in with GitHub to see your workspace.',
            'Sign in once to access all projects.',
          );
        const access = await workspaceAccess(signed.t, signed.l);
        const list = await readCatalog(access.root);
        if (c.req.method === 'POST') {
          if (!fromOwnPage(c.req.raw))
            return crossSite(
              'Only the workspace page can change projects.',
              'Open the project list.',
            );
          if (access.reader || signed.w === false)
            throw fail(
              'NO_ACCESS',
              'This account cannot change projects.',
              'Sign in with write access.',
            );
          if (!isJson(c.req.header('content-type')))
            throw fail('INVALID_INPUT', 'Expected JSON.', 'Use the workspace page.');
          const body = await readBody(c.req.raw, 16384);
          if (body === undefined)
            throw fail('INVALID_INPUT', 'Workspace request too large.', 'Use a smaller request.');
          let input: { action?: string; input?: unknown };
          try {
            input = JSON.parse(body);
          } catch {
            throw fail('INVALID_INPUT', 'Invalid JSON.', 'Use the workspace page.');
          }
          if (
            !input ||
            !['initialize', 'create', 'rename', 'archive', 'restore'].includes(input.action ?? '')
          )
            throw fail('INVALID_INPUT', 'Unknown workspace action.', 'Use the workspace page.');
          const catalog = await mutateCatalog(
            access.root,
            access.boardFor,
            env,
            signed.l,
            input.action as Action,
            input.input,
          );
          return c.json(
            { ok: true, value: { initialized: true, projects: catalog.projects, canChange: true } },
            200,
            { 'cache-control': 'no-store', 'x-clara-workspace': '1' },
          );
        }
        // The landing does not fan out to load every board. Timers can be checked explicitly.
        return c.json(
          {
            ok: true,
            value: {
              initialized: list !== null,
              projects: list?.projects ?? [],
              canChange: !access.reader && signed.w !== false,
            },
          },
          200,
          { 'cache-control': 'no-store', 'x-clara-workspace': '1' },
        );
      } catch (error) {
        return workspaceError(error);
      }
    });
    app.get('/api/workspace/timers', async (c) => {
      try {
        const signed = await signedIn(c.req.raw);
        if (!signed) throw fail('NOT_SIGNED_IN', 'Sign in to see timers.', 'Sign in first.');
        const access = await workspaceAccess(signed.t, signed.l);
        const catalog = await readCatalog(access.root);
        const timers = [];
        // Explicit request only; sequential to bound GitHub request concurrency.
        for (const p of catalog?.projects ?? []) {
          if (p.archived) continue;
          const log = await loadLog(access.boardFor(p.slug));
          for (const timer of foldTime(log.events).timers)
            if (timer.actor === signed.l)
              timers.push({
                slug: p.slug,
                name: p.name,
                ticket: timer.ticket,
                stopped: !!timer.stopped,
              });
        }
        return c.json({ ok: true, value: timers }, 200, { 'cache-control': 'no-store' });
      } catch (error) {
        return workspaceError(error);
      }
    });
  }

  // MCP: a fresh server for each request, acting with the token that came with it. It keeps
  // nothing between requests, so it runs on a host that starts a function per request.
  app.all(options.workspace ? '/api/projects/:slug/mcp' : '/api/mcp', async (c) => {
    const header = c.req.header('authorization') ?? '';
    const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    // Only a missing or refused token asks the client to authenticate; a rate limit or
    // GitHub having trouble is not a reason for it to drop the token it has.
    const refuse = (message: string, hint: string, status = 401) =>
      c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32001, message: `${message} ${hint}` } },
        status as 401,
        status === 401 ? { 'www-authenticate': 'Bearer realm="clara"' } : {},
      );
    if (token === undefined) {
      return refuse(
        'This endpoint needs a GitHub token.',
        'Send a fine-grained token for the board’s repository as `Authorization: Bearer <token>`.',
      );
    }
    let session: Session;
    try {
      const actor = await login(token);
      session = options.workspace
        ? await workspaceSession(token, actor, c.req.param('slug') ?? null)
        : sessionFor(token, await fingerprint(token));
    } catch (error) {
      if (isClaraError(error)) return refuse(error.message, error.hint, statusOf(error));
      throw error;
    }

    const handler = createMcpHandler(
      () =>
        createServer({
          session: () => session,
          ...(options.workspace && archivedSessions.has(session) && { readOnly: true }),
          ...(options.onBug === undefined ? {} : { onBug: options.onBug }),
        }),
      { responseMode: 'json', ...(options.onBug === undefined ? {} : { onerror: options.onBug }) },
    );
    try {
      const answer = await handler.fetch(c.req.raw);
      const out = new Response(answer.body, answer);
      out.headers.set('cache-control', 'no-store');
      return out;
    } finally {
      await handler.close();
    }
  });

  if (options.workspace)
    app.all('/api/mcp', (c) =>
      c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Use /api/projects/<slug>/mcp with a GitHub token.' },
        },
        404,
      ),
    );
  const board = createApp({
    caller,
    account: ({ session }) => ({
      repo: options.repo,
      signedIn: !guests.has(session),
      ...(options.workspace && { hostedWorkspace: true, archived: actuallyArchived.has(session) }),
      ...(readers.has(session) && { canChange: false }),
    }),
    live: ({ session, actor }) =>
      liveBoard({
        session,
        actor,
        ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
        streamMs: options.streamMs ?? STREAM_MS,
        ...(options.onBug === undefined ? {} : { onBug: options.onBug }),
      }),
    ...(options.assets === undefined ? {} : { assets: options.assets }),
    ...(options.onBug === undefined ? {} : { onBug: options.onBug }),
  });

  app.use('/api/ops/*', async (c, next) => {
    if (isWrite(c.req.method) && !fromOwnPage(c.req.raw)) {
      return crossSite(
        'Only the board’s own page can change the board.',
        'Open the board and make the change there.',
      );
    }
    return next();
  });

  app.route('/', board);
  return app;
}
