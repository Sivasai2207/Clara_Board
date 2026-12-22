import { Hono } from 'hono';
import { systemEnv } from '../library/env.js';
import { fail, isClaraError } from '../library/errors.js';
import { loadLog } from '../library/log/log.js';
import { boardGet } from '../library/ops/board.js';
import { execute, type Session } from '../library/ops/engine.js';
import { canProject, roster } from '../library/organization/authz.js';
import { OrgStore } from '../library/organization/store.js';
import {
  actorId,
  isAdmin,
  type OrgSnapshot,
  type OrgUser,
  projects,
} from '../library/organization/types.js';
import { gitHubCache, gitHubStorage } from '../library/storage/github.js';
import { foldTime } from '../library/time/model.js';
import { createApp } from './app.js';
import { type HostedOptions, sealer } from './hosted.js';
import { isWrite, SECURITY_HEADERS, statusOf } from './http.js';
import { message } from './live.js';
import {
  archived,
  authorizeBoard,
  contexts,
  filteredBoardValue,
  orgBoardSession,
} from './organization-board.js';
import { registerEffortRoutes } from './organization-effort.js';
import { githubIdentityProvider } from './organization-identity.js';
import { registerMcpRoutes } from './organization-mcp.js';
import { readWaiting, waitingCookie, waitingView } from './organization-onboarding.js';
import { registerOrgRoutes } from './organization-routes.js';
import {
  acceptIdentity,
  type OrgSigned,
  registrationFull,
  sessionUser,
} from './organization-session.js';

function boardContext(session: Session) {
  const value = contexts.get(session);
  if (!value) throw fail('NO_ACCESS', 'Missing organization scope.', 'Refresh.');
  return value;
}
const cookie = '__Host-clara-org',
  stateCookie = '__Host-clara-org-state';
const IDLE_MS = 60 * 60 * 1000;
interface OrgSession extends OrgSigned {
  idleExpiresAt: number;
  absoluteExpiresAt: number;
}
const safeReturn = (path: string | undefined) =>
  path &&
  path.length <= 400 &&
  /^#\/(?:workspaces(?:\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_/?=&.-]+)?)?|organization(?:\/[a-zA-Z0-9_/?=&.-]+)?|account)$/.test(
    path,
  )
    ? '/' + path
    : '/#/workspaces';
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const readCookie = (r: Request, name: string) =>
  r.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + '='))
    ?.slice(name.length + 1);
const setCookie = (name: string, value: string, age: number) =>
  name + '=' + value + '; Path=/; Max-Age=' + age + '; HttpOnly; SameSite=Lax; Secure';
function problem(error: unknown): Response {
  const known = isClaraError(error);
  const code = known ? error.code : 'STORAGE_ERROR';
  const status = known && code !== 'STORAGE_ERROR' ? statusOf(error) : 503;
  // Storage details, raw input and repo paths are not returned on organization surfaces.
  const text =
    code === 'NOT_SIGNED_IN'
      ? 'Sign in to Clara.'
      : code === 'NO_ACCESS'
        ? 'This action is not available to your account.'
        : code === 'NOT_FOUND'
          ? 'Not found.'
          : code === 'STORAGE_ERROR'
            ? 'Clara could not verify its data.'
            : known
              ? error.message
              : 'Clara could not verify its data.';
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code,
        message: text,
        hint: 'Retry or ask your administrator.',
        requestId: crypto.randomUUID(),
        retryable: status === 409 || status === 503,
      },
    }),
    {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
    },
  );
}
function loginProblem(error: unknown): Response {
  const status = problem(error).status;
  const reason =
    status === 403
      ? isClaraError(error) && error.message === registrationFull
        ? registrationFull
        : 'This GitHub account cannot sign in. Ask an administrator to review your access.'
      : status === 503
        ? 'Clara could not verify access. Try again shortly.'
        : 'Sign-in did not finish. Please start again.';
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clara sign-in</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:1rem"><h1>Clara sign-in</h1><p>' +
      reason +
      '</p><a href="/#/workspaces">Return to Clara</a></body></html>',
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': setCookie(stateCookie, '', 0),
        'cache-control': 'private, no-store',
      },
    },
  );
}
export function organizationHostedApp(options: HostedOptions): Hono {
  if (!options.organization || !options.url || options.publicRead)
    throw fail(
      'INVALID_INPUT',
      'Invalid organization configuration.',
      'Review organization mode settings.',
    );
  const config = options.organization,
    origin = options.url;
  const api = (options.api ?? 'https://api.github.com').replace(/\/+$/, '');
  const web = (options.web ?? 'https://github.com').replace(/\/+$/, '');
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  const env = options.env ?? systemEnv();
  const now = () => env.clock.now().getTime();
  // Only static stage codes and HTTP statuses, never request data or raw errors.
  const diagnose = (stage: string, httpStatus?: number) => {
    console.warn('[clara organization storage]', stage, httpStatus ?? '');
  };
  const seal = sealer(options.secret, now),
    provider = githubIdentityProvider(api, options.repo, config, request, now, diagnose);
  // The encrypted deadlines are authoritative even when browsers keep an obsolete cookie.
  // Pre-upgrade cookies have no deadlines and must sign in once against the new policy.
  const readSession = async (r: Request): Promise<OrgSession> => {
    const session = await seal.open<OrgSession>(cookie, readCookie(r, cookie));
    const at = now();
    if (
      !session ||
      !Number.isSafeInteger(session.idleExpiresAt) ||
      !Number.isSafeInteger(session.absoluteExpiresAt) ||
      session.idleExpiresAt > session.absoluteExpiresAt ||
      session.idleExpiresAt <= at
    )
      throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
    return session;
  };
  const issueSession = async (u: OrgUser, at: number, absoluteExpiresAt?: number) => {
    const absolute = absoluteExpiresAt ?? at + (options.sessionSeconds ?? 8 * 60 * 60) * 1000;
    const session: OrgSession = {
      id: u.id,
      version: u.authVersion,
      absoluteExpiresAt: absolute,
      idleExpiresAt: Math.min(at + IDLE_MS, absolute),
    };
    const seconds = Math.ceil((session.idleExpiresAt - now()) / 1000);
    if (seconds <= 0) throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
    return {
      session,
      header: setCookie(cookie, await seal.seal(cookie, session, seconds), seconds),
    };
  };
  const pending = async (r: Request) =>
    readWaiting(await seal.open(waitingCookie, readCookie(r, waitingCookie)), now());
  const publicSession = (session: OrgSession) => ({
    idleExpiresAt: new Date(session.idleExpiresAt).toISOString(),
    absoluteExpiresAt: new Date(session.absoluteExpiresAt).toISOString(),
    serverNow: new Date(now()).toISOString(),
  });
  const cache = gitHubCache();
  // A request obtains a server-only installation credential, never a person's OAuth token.
  const store = async () =>
    new OrgStore(
      gitHubStorage({
        repo: options.repo,
        branch: options.branch,
        path: '',
        api,
        fetch: request,
        token: await provider.storageToken(),
        cache,
      }),
      env,
      config.ownerGithubId,
    );
  const snap = async (st: OrgStore) => {
    const s = await st.snapshot().catch((error: unknown) => {
      diagnose('SNAPSHOT_UNAVAILABLE');
      throw error;
    });
    if (
      s.manifest.users.find((u) => u.id === s.manifest.ownerId)?.githubId !== config.ownerGithubId
    )
      throw fail('STORAGE_ERROR', 'Owner bootstrap mismatch.', 'Review migration.');
    return s;
  };
  const principal = async (r: Request, s: OrgSnapshot, signed?: OrgSession): Promise<OrgUser> => {
    if (
      s.manifest.users.find((u) => u.id === s.manifest.ownerId)?.githubId !== config.ownerGithubId
    )
      throw fail('STORAGE_ERROR', 'Owner bootstrap mismatch.', 'Review migration.');
    const user = sessionUser(s, signed ?? (await readSession(r)));
    if (r.method === 'POST' && new URL(r.url).pathname === '/api/organization/users')
      rate('invite:' + user.id, 20);
    return user;
  };
  const selected = async (r: Request) => {
    const st = await store(),
      s = await snap(st),
      u = await principal(r, s);
    const slug = r.headers.get('x-clara-project');
    const p = s.catalog.projects.find((p) => p.slug === slug);
    if (!p || !canProject(s, u, p.id))
      throw fail('NOT_FOUND', 'Project not found.', 'Select an accessible project.');
    return { st, s, u, p, session: orgBoardSession(st, s, u, p.id) };
  };
  // In-process burst limiter, not a distributed Vercel quota. Provider rate limits
  // still apply and the storage refuses on API failure. No identity or token is logged.
  const buckets = new Map<string, { at: number; count: number }>();
  function rate(key: string, max: number) {
    const at = now();
    if (buckets.size >= 1000) {
      for (const [k, v] of buckets) if (at - v.at >= 60000) buckets.delete(k);
      if (buckets.size >= 1000 && !buckets.has(key))
        throw fail('RATE_LIMITED', 'Request limit reached.', 'Retry in one minute.');
    }
    let b = buckets.get(key);
    if (!b || at - b.at >= 60000) {
      b = { at, count: 0 };
      buckets.set(key, b);
    }
    if (++b.count > max)
      throw fail('RATE_LIMITED', 'Request limit reached.', 'Retry in one minute.');
  }
  const app = new Hono();
  app.onError((e) => problem(e));
  app.use('*', async (c, next) => {
    // Disallow cross-origin requests carrying cookie auth, including all board POST reads.
    const path = c.req.path;
    const mcp = /^\/api\/workspaces\/[^/]+\/projects\/[^/]+\/mcp$/.test(path);
    if (
      path.startsWith('/api/') &&
      isWrite(c.req.method) &&
      !mcp &&
      (c.req.header('origin') !== origin ||
        (c.req.header('sec-fetch-site') !== undefined &&
          c.req.header('sec-fetch-site') !== 'same-origin'))
    )
      c.res = problem(fail('NO_ACCESS', 'Cross-origin request refused.', 'Use the Clara page.'));
    else await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
    if (path.startsWith('/api/')) c.res.headers.set('cache-control', 'private, no-store');
    if (path === '/api/me') c.res.headers.set('x-clara-organization', '1');
  });
  app.get('/api/auth/login', async (c) => {
    rate('auth-login', 120);
    const state = random(),
      verifier = random(),
      returnPath = safeReturn(c.req.query('return'));
    const challenge = Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    ).toString('base64url');
    const to = new URL(web + '/login/oauth/authorize');
    Object.entries({
      client_id: options.clientId,
      redirect_uri: origin + '/api/auth/callback',
      state,
      scope: '',
      allow_signup: 'false',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).forEach(([k, v]) => {
      to.searchParams.set(k, v);
    });
    c.header(
      'set-cookie',
      setCookie(
        stateCookie,
        await seal.seal(stateCookie, { state, verifier, returnPath }, 600),
        600,
      ),
    );
    return c.redirect(to.href, 302);
  });
  app.get('/api/auth/callback', async (c) => {
    rate('auth-callback', 120);
    const expected = await seal.open<{ state: string; verifier: string; returnPath?: string }>(
      stateCookie,
      readCookie(c.req.raw, stateCookie),
    );
    c.header('set-cookie', setCookie(stateCookie, '', 0));
    if (
      !expected ||
      !c.req.query('state') ||
      expected.state !== c.req.query('state') ||
      !c.req.query('code')
    ) {
      return loginProblem(fail('INVALID_INPUT', 'Sign-in did not finish.', 'Restart sign-in.'));
    }
    try {
      const r = await request(web + '/login/oauth/access_token', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          code: c.req.query('code') ?? '',
          redirect_uri: origin + '/api/auth/callback',
          code_verifier: expected.verifier,
        }).toString(),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!r.ok) throw fail('NO_ACCESS', 'Sign-in denied.', 'Try again.');
      const token = ((await r.json()) as { access_token?: unknown }).access_token;
      if (typeof token !== 'string') throw fail('NO_ACCESS', 'Sign-in denied.', 'Try again.');
      const id = await provider.current(token),
        st = await store();
      await snap(st);
      const u = await acceptIdentity(st, id, 'oauth');
      c.res.headers.append('set-cookie', setCookie(waitingCookie, '', 0));
      c.res.headers.append('set-cookie', (await issueSession(u, now())).header);
      return c.redirect(safeReturn(expected.returnPath?.slice(1)), 302);
    } catch (e) {
      return loginProblem(e);
    }
  });
  // This is the only route that renews an existing session. Keep it out of polling,
  // background refresh, event streams and MCP so open tabs cannot keep each other alive.
  app.post('/api/auth/activity', async (c) => {
    const at = now();
    const r = c.req.raw;
    const signed = await readSession(r);
    const st = await store();
    const s = await snap(st);
    const u = await principal(r, s, signed);
    if (signed.idleExpiresAt <= now())
      throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
    // Use arrival time, not completion time: a delayed request never awards additional
    // idle time. Concurrent responses cannot move the fixed absolute deadline.
    const renewed = await issueSession(u, at, signed.absoluteExpiresAt);
    c.header('set-cookie', renewed.header);
    return c.json({ ok: true, value: publicSession(renewed.session) });
  });
  app.post('/api/auth/complete-onboarding', async (c) => {
    const candidate = await pending(c.req.raw);
    if (!candidate) throw fail('NOT_SIGNED_IN', 'Sign in to Clara.', 'Use GitHub sign-in.');
    rate('onboard:' + candidate.identity.id, 20);
    const st = await store();
    const s = await snap(st);
    if (
      candidate.expiresAt <= now() ||
      !waitingView(s, candidate.identity, new Date(now())).canCompleteOnboarding
    )
      throw fail('NO_ACCESS', 'No active invitation.', 'Ask an administrator.');
    // Re-check identity and invitation inside acceptIdentity's revision-checked write.
    const u = await acceptIdentity(st, candidate.identity, 'invitation');
    const issued = await issueSession(u, now());
    c.res.headers.append('set-cookie', issued.header);
    c.res.headers.append('set-cookie', setCookie(waitingCookie, '', 0));
    return c.json({ ok: true, value: true });
  });
  app.post('/api/auth/logout', async (c) => {
    c.res.headers.append('set-cookie', setCookie(waitingCookie, '', 0));
    if (!readCookie(c.req.raw, cookie) && (await pending(c.req.raw))) return c.redirect('/', 303);
    const st = await store(),
      s = await snap(st),
      u = await principal(c.req.raw, s);
    await st.transact(u.id, 'session.logout', u.id, undefined, {}, (_s, current) => {
      if (current.authVersion !== u.authVersion)
        throw fail('NOT_SIGNED_IN', 'Session ended.', 'Sign in again.');
      current.authVersion++;
      return { result: true };
    });
    c.res.headers.append('set-cookie', setCookie(cookie, '', 0));
    return c.redirect('/', 303);
  });
  app.get('/api/me', async (c) => {
    try {
      const st = await store(),
        s = await snap(st);
      if (!readCookie(c.req.raw, cookie)) {
        const candidate = await pending(c.req.raw);
        if (candidate)
          return c.json({ ok: true, value: waitingView(s, candidate.identity, new Date(now())) });
      }
      const signed = await readSession(c.req.raw);
      const u = await principal(c.req.raw, s, signed);
      return c.json({
        ok: true,
        value: {
          user: u,
          organization: { id: s.manifest.id, name: s.manifest.name, timezone: s.manifest.timezone },
          admin: isAdmin(u),
          session: publicSession(signed),
        },
      });
    } catch (e) {
      return problem(e);
    }
  });
  const context = {
    store,
    principal,
    resolveLogin: provider.resolve,
    env,
    origin,
    boardSession: orgBoardSession,
  };
  registerOrgRoutes(app, context);
  registerEffortRoutes(app, context);
  registerMcpRoutes(app, context);
  // Old owner-PAT and unscoped catalog routes are intentionally disabled. The native board
  // query parameter remains a compatibility URL; the selected slug is resolved after auth.
  app.all('/api/mcp', () => problem(fail('NOT_FOUND', 'Not found.', 'Use a scoped credential.')));
  app.all('/api/projects/:slug/mcp', () =>
    problem(fail('NOT_FOUND', 'Not found.', 'Use a scoped credential.')),
  );
  app.all('/api/workspace', () => problem(fail('NOT_FOUND', 'Not found.', 'Open Workspaces.')));
  app.get('/api/workspace/timers', async (c) => {
    const st = await store(),
      s = await snap(st),
      u = await principal(c.req.raw, s);
    const timers = [];
    for (const p of projects(s))
      if (canProject(s, u, p.id) && !archived(s, p.id)) {
        const log = await loadLog(orgBoardSession(st, s, u, p.id).storage);
        for (const timer of foldTime(log.events).timers)
          if (timer.actor === actorId(u))
            timers.push({
              slug: p.slug,
              name: p.name,
              ticket: timer.ticket,
              stopped: !!timer.stopped,
            });
      }
    return c.json({ ok: true, value: timers });
  });
  // Freshly authorized snapshot per connection. No event payload from somebody else's time
  // and no additional data after revision changes; reconnect after a bounded interval.
  app.get('/api/events', async (c) => {
    const { session, u, s, p } = await selected(c.req.raw);
    const value = filteredBoardValue(
      boardContext(session),
      'board.get',
      (await execute(boardGet, session, actorId(u), {})).value,
    );
    // Browser-only presentation metadata. Keep the general board operation and MCP contract
    // unchanged. A reconnect replaces this projection from that session's authorized snapshot.
    const people = roster(s, p.id);
    const names = new Set<string>(),
      duplicates = new Set<string>();
    for (const person of people) {
      const key = (person.name.trim() || person.login).toLowerCase();
      if (names.has(key)) duplicates.add(key);
      names.add(key);
    }
    const assigneeLabels = Object.fromEntries(
      people.map((person) => {
        const name = person.name.trim() || person.login;
        return [
          actorId(person),
          {
            display: duplicates.has(name.toLowerCase()) ? name + ' (@' + person.login + ')' : name,
            login: person.login,
          },
        ];
      }),
    );
    const board = { ...(value as Record<string, unknown>), assigneeLabels };
    await session.storage.version();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(message('board', board)));
        const timer = setTimeout(
          () => {
            try {
              controller.enqueue(new TextEncoder().encode(message('again', {})));
              controller.close();
            } catch {}
          },
          Math.min(options.pollMs ?? 15000, 15000),
        );
        c.req.raw.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      },
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'private, no-store' },
    });
  });
  const board = createApp({
    safeErrors: true,
    caller: async (r) => {
      const { session, u } = await selected(r);
      return { session, actor: actorId(u) };
    },
    account: ({ session }) => {
      const { s, pid } = boardContext(session);
      return {
        repo: 'Private organization',
        signedIn: true,
        hostedWorkspace: true,
        archived: archived(s, pid),
        ...(archived(s, pid) ? { canChange: false as const } : {}),
      };
    },
    authorizeOperation: ({ session }, name, input) =>
      authorizeBoard(boardContext(session), name, input),
    filterOperation: ({ session }, name, value) =>
      filteredBoardValue(boardContext(session), name, value),
    ...(options.assets ? { assets: options.assets } : {}),
  });
  // Retry only confirmed CAS conflicts; each attempt obtains a new session and ACL snapshot.
  // Never retry a transport failure or a business-rule refusal (the previous write may have landed).
  app.post('/api/ops/:name', async (c) => {
    const raw = c.req.raw;
    for (let attempt = 0; attempt < 3; attempt++) {
      const answer = await board.fetch(raw.clone());
      if (answer.status !== 409 || attempt === 2) return answer;
      const parsed = (await answer
        .clone()
        .json()
        .catch(() => null)) as { error?: { code?: string } } | null;
      if (parsed?.error?.code !== 'CONFLICT') return answer;
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1) + Math.random() * 30));
    }
    return problem(fail('CONFLICT', 'Project changed.', 'Refresh and retry.'));
  });
  app.route('/', board);
  return app;
}
