/** Application-issued, project-bound MCP credentials for organization mode.
 * Authentication is independent of both GitHub identity OAuth and the server's storage token.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../library/env.js';
import { fail, isClaraError } from '../library/errors.js';
import type { Session } from '../library/ops/engine.js';
import { activeUser, canProject } from '../library/organization/authz.js';
import { auditChange, type OrgStore } from '../library/organization/store.js';
import type { Credential, OrgSnapshot, OrgUser } from '../library/organization/types.js';
import { createServer } from '../mcp/server.js';
import { readsOnly } from '../mcp/tools.js';
import { isJson, readBody, statusOf } from './http.js';
import {
  authorizeMcpOperation,
  MCP_DEFAULT_SCOPE,
  MCP_SCOPES,
  organizationTools,
} from './organization-mcp-policy.js';

const MAX_ACTIVE_CREDENTIALS = 12;
const MAX_PER_MINUTE_PER_CREDENTIAL = 60;
const MAX_PER_MINUTE_PER_USER = 120;
const MAX_MCP_REQUEST = 256_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NO_STORE = { 'cache-control': 'private, no-store' } as const;
const TOKEN_PATTERN =
  /^clara_([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/;
const createInput = z.strictObject({
  projectId: z.uuid(),
  label: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((s) => !/[\p{Cc}\p{Cs}]/u.test(s)),
  scopes: z
    .array(z.enum(MCP_SCOPES))
    .min(1)
    .max(MCP_SCOPES.length)
    .default([MCP_DEFAULT_SCOPE])
    .refine((s) => new Set(s).size === s.length),
  expiryDays: z.number().int().min(1).max(90).default(30),
});

export interface OrgMcpContext {
  store(): Promise<OrgStore>;
  principal(req: Request, s: OrgSnapshot): Promise<OrgUser>;
  env: Env;
  origin?: string;
  boardSession(
    store: OrgStore,
    s: OrgSnapshot,
    u: OrgUser,
    pid: string,
    agent?: { credentialId: string },
  ): Session;
}
function denied(): never {
  throw fail(
    'NOT_FOUND',
    'Project not found or not accessible.',
    'Choose a project you have permission to access.',
  );
}
function authFailed(): never {
  throw fail(
    'NOT_SIGNED_IN',
    'MCP credential is missing or invalid.',
    'Create an authorized project credential and send it in the Authorization header.',
  );
}
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export const credentialActor = (id: string) => `agent:org-${id.replaceAll('-', '')}`;
export const credentialEndpoint = (s: OrgSnapshot, pid: string) =>
  '/api/workspaces/' +
  encodeURIComponent(s.manifest.projectWorkspaces[pid] ?? '') +
  '/projects/' +
  encodeURIComponent(pid) +
  '/mcp';

function publicCredential(s: OrgSnapshot, credential: Credential) {
  return {
    id: credential.id,
    userId: credential.userId,
    projectId: credential.projectId,
    label: credential.label,
    scopes: credential.scopes,
    createdAt: credential.createdAt,
    expiresAt: credential.expiresAt,
    ...(credential.revokedAt ? { revokedAt: credential.revokedAt } : {}),
    endpoint: credentialEndpoint(s, credential.projectId),
  };
}
function usableProject(s: OrgSnapshot, u: OrgUser, pid: string, wid?: string): void {
  const parent = s.manifest.projectWorkspaces[pid];
  const project = s.catalog.projects.find((p) => p.id === pid);
  const workspace = s.manifest.workspaces.find((w) => w.id === parent);
  if (!project || !workspace || (wid !== undefined && wid !== parent) || !canProject(s, u, pid))
    denied();
  if (project.archived || workspace.archived) denied();
}
function usableCredential(s: OrgSnapshot, id: string, now: number, pid: string, wid?: string) {
  const credential = s.manifest.credentials.find((item) => item.id === id);
  if (
    !credential ||
    credential.revokedAt ||
    Date.parse(credential.expiresAt) <= now ||
    credential.scopes.length === 0 ||
    credential.scopes.some((scope) => !MCP_SCOPES.includes(scope as (typeof MCP_SCOPES)[number]))
  )
    authFailed();
  if (credential.projectId !== pid) denied();
  const user = activeUser(s, credential.userId);
  usableProject(s, user, pid, wid);
  return { credential, user };
}
export function authenticateMcp(
  s: OrgSnapshot,
  token: string,
  now: number,
  pid: string,
  wid: string,
) {
  const id = TOKEN_PATTERN.exec(token)?.[1];
  if (!id) authFailed();
  const candidate = s.manifest.credentials.find((item) => item.id === id);
  const expected = Buffer.from(candidate?.digest ?? '0'.repeat(64), 'hex');
  if (
    expected.length !== 32 ||
    !timingSafeEqual(expected, Buffer.from(digest(token), 'hex')) ||
    !candidate
  )
    authFailed();
  return usableCredential(s, id, now, pid, wid);
}
/** Isolate-local burst/liveness limit; not a distributed quota. See docs. */
class RateLimit {
  private readonly counts = new Map<string, { deadline: number; count: number }>();
  take(key: string, now: number, limit: number): void {
    if (this.counts.size >= 2000) {
      for (const [existing, bucket] of this.counts)
        if (bucket.deadline <= now) this.counts.delete(existing);
      if (this.counts.size >= 2000 && !this.counts.has(key))
        throw fail('RATE_LIMITED', 'MCP request rate is too high.', 'Try again in one minute.');
    }
    const old = this.counts.get(key);
    const bucket = old && old.deadline > now ? old : { deadline: now + MINUTE, count: 0 };
    if (bucket.count >= limit)
      throw fail('RATE_LIMITED', 'MCP request rate is too high.', 'Try again in one minute.');
    bucket.count += 1;
    this.counts.set(key, bucket);
  }
}
async function body(c: Context): Promise<unknown> {
  if (!isJson(c.req.header('content-type')))
    throw fail('INVALID_INPUT', 'JSON is required.', 'Use the MCP credentials page.');
  const text = await readBody(c.req.raw, 16_384);
  if (text === undefined)
    throw fail(
      'INVALID_INPUT',
      'Credential request is too large.',
      'Use a short credential label.',
    );
  try {
    return JSON.parse(text);
  } catch {
    throw fail('INVALID_INPUT', 'Invalid JSON.', 'Use the MCP credentials page.');
  }
}
/** Organization administrators can revoke credentials except those of the protected owner. */
function revokeAllowed(actor: OrgUser, target: OrgUser, ownerId: string): boolean {
  return (
    actor.id === target.id ||
    ((actor.role === 'OWNER' || actor.role === 'ADMIN') &&
      target.id !== ownerId &&
      target.role !== 'OWNER')
  );
}
function rpcError(status: number, message: string, id: unknown = null, code = -32001): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status,
    headers: {
      ...NO_STORE,
      'content-type': 'application/json; charset=utf-8',
      ...(status === 401 ? { 'www-authenticate': 'Bearer realm="clara"' } : {}),
      ...(status === 429 ? { 'retry-after': '60' } : {}),
      ...(status === 405 ? { allow: 'POST' } : {}),
    },
  });
}
const allowedMethods = new Set([
  'server/discover',
  'initialize',
  'ping',
  'notifications/initialized',
  'notifications/cancelled',
  'tools/list',
  'tools/call',
  'resources/list',
  'prompts/list',
  'resources/templates/list',
]);

export function registerMcpRoutes(app: Hono, ctx: OrgMcpContext): void {
  const list = async (c: Context, other: boolean) => {
    const store = await ctx.store(),
      s = await store.snapshot(),
      user = await ctx.principal(c.req.raw, s);
    const target = other ? s.manifest.users.find((u) => u.id === c.req.param('uid')) : user;
    if (
      !target ||
      (other && (user.role === 'USER' || !revokeAllowed(user, target, s.manifest.ownerId)))
    ) {
      throw fail('NOT_FOUND', 'Credential list not found.', 'Choose an account you can manage.');
    }
    const rawLimit = c.req.query('limit') ?? '50';
    if (!/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100)
      throw fail('INVALID_INPUT', 'Invalid list limit.', 'Use 1 to 100 results.');
    const limit = Number(rawLimit),
      cursor = c.req.query('cursor');
    const matching = s.manifest.credentials
      .filter((credential) => credential.userId === target.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const index = cursor ? matching.findIndex((item) => item.id === cursor) : -1;
    if (cursor && index < 0)
      throw fail('INVALID_INPUT', 'Invalid list cursor.', 'Refresh the credential list.');
    const values = matching.slice(index + 1, index + 1 + limit);
    const nextCursor = matching.length > index + 1 + limit ? values.at(-1)?.id : undefined;
    return c.json(
      {
        ok: true,
        value: values.map((credential) => publicCredential(s, credential)),
        ...(nextCursor ? { nextCursor } : {}),
      },
      200,
      NO_STORE,
    );
  };
  app.get('/api/account/mcp-credentials', (c) => list(c, false));
  app.get('/api/organization/users/:uid/mcp-credentials', (c) => list(c, true));
  app.post('/api/account/mcp-credentials', async (c) => {
    const store = await ctx.store(),
      s = await store.snapshot(),
      user = await ctx.principal(c.req.raw, s);
    const parsed = createInput.safeParse(await body(c));
    if (!parsed.success)
      throw fail(
        'INVALID_INPUT',
        'Credential details are invalid.',
        'Choose an accessible project, supported scopes, and an expiry between 1 and 90 days.',
      );
    const input = parsed.data;
    const id = randomUUID(),
      token = `clara_${id}.${randomBytes(32).toString('base64url')}`;
    const requestKey = c.req.header('idempotency-key');
    // Never return or store the secret in a receipt, audit event, repository file or log.
    // A duplicate idempotency key acknowledges the existing operation but never replays a secret.
    const result = (await store.transact(
      user.id,
      'mcp.credential.create',
      input.projectId,
      requestKey,
      input,
      (current, actor) => {
        if (actor.authVersion !== user.authVersion)
          throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
        usableProject(current, actor, input.projectId);
        const now = ctx.env.clock.now().getTime();
        const owned = current.manifest.credentials.filter(
          (credential) => credential.userId === actor.id,
        );
        if (
          owned.filter(
            (credential) => !credential.revokedAt && Date.parse(credential.expiresAt) > now,
          ).length >= MAX_ACTIVE_CREDENTIALS ||
          owned.filter((credential) => Date.parse(credential.createdAt) > now - MINUTE).length >= 5
        ) {
          throw fail(
            'RATE_LIMITED',
            'Too many credentials are active or created recently.',
            'Revoke unused credentials or wait one minute.',
          );
        }
        if (current.manifest.credentials.length >= 4500)
          throw fail(
            'RATE_LIMITED',
            'The organization has reached its credential history limit.',
            'Ask the owner to review storage capacity.',
          );
        const credential: Credential = {
          id,
          digest: digest(token),
          userId: actor.id,
          projectId: input.projectId,
          label: input.label,
          scopes: input.scopes,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + input.expiryDays * DAY).toISOString(),
        };
        current.manifest.credentials.push(credential);
        return {
          result: publicCredential(current, credential),
          changes: [
            auditChange(
              ctx.env,
              actor.id,
              'mcp.credential.issued',
              credential.id,
              credential.projectId,
            ),
          ],
        };
      },
    )) as ReturnType<typeof publicCredential> | { replayed: true };
    if ('replayed' in result || result.id !== id) {
      throw fail(
        'CONFLICT',
        'Credential creation already completed; its one-time secret cannot be shown again.',
        'Refresh your credentials. Revoke the old credential and create a new one if the secret was lost.',
      );
    }
    return c.json(
      { ok: true, value: { credential: result, token, endpoint: result.endpoint } },
      201,
      NO_STORE,
    );
  });

  const revoke = async (c: Context, other: boolean) => {
    const store = await ctx.store(),
      s = await store.snapshot(),
      user = await ctx.principal(c.req.raw, s);
    const id = c.req.param('id') ?? '';
    const requestedUser = other ? c.req.param('uid') : user.id;
    const target = s.manifest.users.find((u) => u.id === requestedUser);
    if (
      !target ||
      (other && user.role === 'USER') ||
      !revokeAllowed(user, target, s.manifest.ownerId)
    )
      throw fail('NOT_FOUND', 'Credential not found.', 'Choose a credential you can manage.');
    const value = await store.transact(
      user.id,
      'mcp.credential.revoke',
      id,
      undefined,
      { userId: requestedUser },
      (current, actor) => {
        if (actor.authVersion !== user.authVersion)
          throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
        const owner = current.manifest.users.find((u) => u.id === requestedUser);
        const credential = current.manifest.credentials.find(
          (item) => item.id === id && item.userId === requestedUser,
        );
        if (
          !owner ||
          !credential ||
          (other && actor.role === 'USER') ||
          !revokeAllowed(actor, owner, current.manifest.ownerId)
        )
          throw fail('NOT_FOUND', 'Credential not found.', 'Choose a credential you can manage.');
        credential.revokedAt ??= ctx.env.clock.now().toISOString();
        return { result: publicCredential(current, credential) };
      },
    );
    return c.json({ ok: true, value }, 200, NO_STORE);
  };
  app.delete('/api/account/mcp-credentials/:id', (c) => revoke(c, false));
  app.post('/api/organization/users/:uid/mcp-credentials/:id/revoke', (c) => revoke(c, true));

  const rate = new RateLimit();
  app.all('/api/workspaces/:wid/projects/:pid/mcp', async (c) => {
    const raw = c.req.raw,
      wid = c.req.param('wid'),
      pid = c.req.param('pid');
    const origin = raw.headers.get('origin');
    if (origin !== null && origin !== (ctx.origin ?? new URL(raw.url).origin))
      return rpcError(403, 'This request origin is not permitted.');
    const token = /^Bearer (\S+)$/i.exec(raw.headers.get('authorization') ?? '')?.[1];
    if (!token || !TOKEN_PATTERN.test(token))
      return rpcError(401, 'A valid project-specific MCP credential is required.');
    if (raw.method !== 'POST')
      return rpcError(405, 'Stateless JSON-over-HTTP MCP accepts only POST.');
    let id: unknown = null;
    try {
      const now = ctx.env.clock.now().getTime();
      // Bound even unrecognized but structurally valid bearer attempts in a warm isolate.
      rate.take('route:organization-mcp', now, 300);
      const store = await ctx.store(),
        s = await store.snapshot();
      const { credential, user } = authenticateMcp(s, token, now, pid, wid);
      rate.take(`credential:${credential.id}`, now, MAX_PER_MINUTE_PER_CREDENTIAL);
      rate.take(`user:${user.id}`, now, MAX_PER_MINUTE_PER_USER);
      if (!isJson(raw.headers.get('content-type') ?? undefined))
        return rpcError(415, 'JSON is required.', id, -32600);
      // Read and restrict JSON-RPC methods before the SDK; subscriptions could retain private
      // data beyond revocation. Batches and non-object bodies are intentionally unsupported.
      const text = await readBody(raw, MAX_MCP_REQUEST);
      if (text === undefined) return rpcError(413, 'Request is too large.', id, -32600);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return rpcError(400, 'Malformed JSON.', id, -32700);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return rpcError(400, 'A single JSON-RPC message is required.', id, -32600);
      const msg = parsed as Record<string, unknown>;
      id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
      if (typeof msg.method !== 'string' || !allowedMethods.has(msg.method))
        return rpcError(400, 'This MCP method is not supported.', id, -32601);
      const tools = organizationTools(credential.scopes);
      const handler = createMcpHandler(
        () =>
          createServer({
            actor: credentialActor(credential.id),
            session: () => ctx.boardSession(store, s, user, pid, { credentialId: credential.id }),
            restricted: {
              tools,
              authorizeOperation: (name, input) =>
                authorizeMcpOperation(credential.scopes, name, input),
            },
            async onCall(name) {
              const tool = tools.find((value) => value.name === name);
              // The storage adapter adds a credential-aware audit event atomically on writes.
              // Successful reads are audited here, rechecking credential and grant before response.
              if (tool && readsOnly(tool))
                await store.transact(
                  user.id,
                  `mcp.tool.read:${name}`,
                  credential.id,
                  undefined,
                  null,
                  (current) => {
                    const fresh = usableCredential(
                      current,
                      credential.id,
                      ctx.env.clock.now().getTime(),
                      pid,
                      wid,
                    ).credential;
                    if (
                      fresh.digest !== credential.digest ||
                      fresh.scopes.join(':') !== credential.scopes.join(':')
                    )
                      authFailed();
                    return { result: null };
                  },
                );
            },
          }),
        { responseMode: 'json', maxRequestBodySize: MAX_MCP_REQUEST },
      );
      try {
        const answer = await handler.fetch(raw, { parsedBody: parsed });
        const out = new Response(answer.body, answer);
        out.headers.set('cache-control', 'private, no-store');
        return out;
      } finally {
        await handler.close();
      }
    } catch (error) {
      if (!isClaraError(error)) return rpcError(503, 'MCP is temporarily unavailable.', id);
      const status = statusOf(error);
      if (status === 401)
        return rpcError(401, 'MCP credential is missing, expired or revoked.', id);
      if (status === 403 || status === 404)
        return rpcError(404, 'Project not found or not accessible.', id);
      if (status >= 500) return rpcError(503, 'MCP is temporarily unavailable.', id);
      return rpcError(
        status,
        status === 429 ? 'MCP request rate is too high.' : 'MCP request was refused.',
        id,
      );
    }
  });
}
