import { z } from 'zod';
import type { Env } from '../env.js';
import { fail, isClaraError } from '../errors.js';
import type { Change, Storage } from '../storage/types.js';
import { CATALOG, readCatalog } from '../storage/workspace.js';
import { activeUser } from './authz.js';
import {
  type AuditEvent,
  MANIFEST,
  type OrgManifest,
  type OrgSnapshot,
  type OrgUser,
} from './types.js';

const id = z.uuid(),
  stamp = z.iso.datetime(),
  text = z.string().min(1).max(160),
  github = z.string().regex(/^[1-9][0-9]{0,19}$/);
const role = z.enum(['OWNER', 'ADMIN', 'USER']);
const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);
const manifestSchema = z.strictObject({
  version: z.literal(3),
  id,
  name: text,
  timezone: z
    .string()
    .max(100)
    .refine((t) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: t });
        return true;
      } catch {
        return false;
      }
    }),
  ownerId: id,
  createdAt: stamp,
  users: z
    .array(
      z.strictObject({
        id,
        githubId: github,
        login,
        name: text,
        role,
        status: z.enum(['INVITED', 'ACTIVE', 'SUSPENDED']),
        authVersion: z.number().int().nonnegative(),
        createdAt: stamp,
        inviteExpires: stamp.optional(),
        lastLoginAt: stamp.optional(),
        legacyActor: z.string().max(40).optional(),
      }),
    )
    .max(500),
  workspaces: z
    .array(
      z.strictObject({
        id,
        slug: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(64),
        name: text,
        description: z.string().max(2000),
        archived: z.boolean(),
        createdAt: stamp,
        createdBy: id,
      }),
    )
    .max(100),
  projectWorkspaces: z.record(id, id),
  grants: z
    .array(
      z.strictObject({
        scope: z.enum(['workspace', 'project']),
        scopeId: id,
        userId: id,
        role: z.enum(['MEMBER', 'MANAGER']),
        createdAt: stamp,
        grantedBy: id,
      }),
    )
    .max(20000),
  teams: z
    .array(
      z.strictObject({
        id,
        name: text,
        description: z.string().max(2000),
        archived: z.boolean(),
        createdAt: stamp,
      }),
    )
    .max(500),
  memberships: z
    .array(
      z.strictObject({
        teamId: id,
        userId: id,
        from: day,
        to: day.optional(),
        primary: z.boolean(),
      }),
    )
    .max(20000),
  credentials: z
    .array(
      z.strictObject({
        id,
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        userId: id,
        projectId: id,
        label: text,
        scopes: z
          .array(z.enum(['tickets:read', 'tickets:write', 'comments:write', 'time:read:own']))
          .max(4),
        createdAt: stamp,
        expiresAt: stamp,
        revokedAt: stamp.optional(),
      }),
    )
    .max(5000),
  receipts: z.record(
    z.string().max(300),
    z.strictObject({ hash: z.string().regex(/^[a-f0-9]{64}$/), result: z.unknown() }),
  ),
});
const conflict = () => fail('CONFLICT', 'Organization data changed.', 'Refresh and retry.');
const invalid = () =>
  fail(
    'STORAGE_ERROR',
    'Organization data is unavailable or invalid.',
    'Ask the owner to review the migration and storage.',
  );
const unique = <T>(values: T[]) => new Set(values).size === values.length;
export function validateManifest(raw: unknown, catalog: OrgSnapshot['catalog']): OrgManifest {
  const p = manifestSchema.safeParse(raw);
  if (!p.success) throw invalid();
  const m = p.data as OrgManifest;
  const u = new Set(m.users.map((x) => x.id)),
    w = new Set(m.workspaces.map((x) => x.id)),
    projects = new Set(catalog.projects.map((x) => x.id)),
    t = new Set(m.teams.map((x) => x.id));
  if (
    !unique(catalog.projects.map((p) => m.projectWorkspaces[p.id] + ':' + p.key)) ||
    !unique(m.users.map((x) => x.id)) ||
    !unique(m.users.map((x) => x.githubId)) ||
    !unique(m.users.filter((x) => x.legacyActor).map((x) => x.legacyActor)) ||
    !unique(m.workspaces.map((x) => x.id)) ||
    !unique(m.workspaces.map((x) => x.slug)) ||
    !unique(m.teams.map((x) => x.id)) ||
    !unique(m.credentials.map((x) => x.id)) ||
    !unique(m.credentials.map((x) => x.digest)) ||
    !unique(m.grants.map((g) => g.scope + ':' + g.scopeId + ':' + g.userId)) ||
    m.users.filter((x) => x.role === 'OWNER').length !== 1 ||
    !m.users.some((x) => x.id === m.ownerId && x.role === 'OWNER' && x.status === 'ACTIVE') ||
    Object.keys(m.projectWorkspaces).length !== projects.size ||
    Object.entries(m.projectWorkspaces).some(([pid, wid]) => !projects.has(pid) || !w.has(wid)) ||
    m.workspaces.some((x) => !u.has(x.createdBy)) ||
    m.grants.some(
      (g) =>
        !u.has(g.userId) ||
        !u.has(g.grantedBy) ||
        !(g.scope === 'workspace' ? w : projects).has(g.scopeId),
    ) ||
    m.memberships.some(
      (x) => !u.has(x.userId) || !t.has(x.teamId) || (x.to !== undefined && x.to <= x.from),
    ) ||
    m.credentials.some(
      (x) => !u.has(x.userId) || !projects.has(x.projectId) || x.expiresAt <= x.createdAt,
    ) ||
    Object.keys(m.receipts).length > 10000
  )
    throw invalid();
  // No overlapping primary reporting affiliation or repeated team membership for a user.
  const membership = m.memberships.slice().sort((a, b) => a.from.localeCompare(b.from));
  const ends = new Map<string, string>();
  for (const item of membership) {
    for (const key of [
      item.userId + ':' + item.teamId,
      ...(item.primary ? [item.userId + ':primary'] : []),
    ]) {
      if ((ends.get(key) ?? '') > item.from) throw invalid();
      ends.set(key, item.to ?? '9999-12-31');
    }
  }
  return m;
}
export function auditChange(
  env: Env,
  actor: string,
  action: string,
  target: string,
  detail?: string,
): Change {
  const at = env.clock.now().toISOString();
  const id = crypto.randomUUID();
  const event: AuditEvent = { id, at, actor, action, target, ...(detail ? { detail } : {}) };
  return {
    type: 'write',
    path: 'organization/audit/' + at.slice(0, 7) + '/' + id + '.json',
    content: JSON.stringify(event) + '\n',
    ifTag: null,
  };
}
async function hash(value: unknown): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))),
    ),
  )
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}
export class OrgStore {
  constructor(
    public readonly root: Storage,
    public readonly env: Env,
    private readonly ownerGithubId?: string,
  ) {}
  readAt(revision: string): Storage {
    const root = this.root as Storage & { pin?: (v: string) => Storage };
    return root.pin?.(revision) ?? root;
  }
  async snapshot(): Promise<OrgSnapshot> {
    for (let n = 0; n < 3; n++) {
      const revision = await this.root.version();
      const read = this.readAt(revision);
      const [file, catalog] = await Promise.all([read.read(MANIFEST), readCatalog(read, true)]);
      if ((await this.root.version()) !== revision) continue;
      if (!file || !catalog || file.content.length > 5_000_000) throw invalid();
      let raw: unknown;
      try {
        raw = JSON.parse(file.content);
      } catch {
        throw invalid();
      }
      const manifest = validateManifest(raw, catalog);
      if (
        this.ownerGithubId &&
        manifest.users.find((u) => u.id === manifest.ownerId)?.githubId !== this.ownerGithubId
      )
        throw invalid();
      return { revision, manifest, catalog };
    }
    throw conflict();
  }
  async transact(
    actorId: string,
    action: string,
    target: string,
    requestKey: string | undefined,
    body: unknown,
    fn: (
      s: OrgSnapshot,
      u: OrgUser,
    ) => Promise<{ result: unknown; changes?: Change[] }> | { result: unknown; changes?: Change[] },
  ): Promise<unknown> {
    if (requestKey !== undefined && !/^[a-zA-Z0-9_-]{8,128}$/.test(requestKey))
      throw fail('INVALID_INPUT', 'Invalid request key.', 'Generate a new request key.');
    const key = requestKey ? actorId + ':' + action + ':' + requestKey : undefined;
    const fingerprint = key ? await hash({ target, body }) : undefined;
    for (let retry = 0; retry < 3; retry++) {
      const s = await this.snapshot();
      const user = activeUser(s, actorId);
      const prior = key ? s.manifest.receipts[key] : undefined;
      if (prior) {
        if (prior.hash !== fingerprint) throw conflict();
        return { replayed: true };
      }
      const { result, changes = [] } = await fn(s, user);
      if (key && fingerprint)
        s.manifest.receipts[key] = { hash: fingerprint, result: { replayed: true } };
      validateManifest(s.manifest, s.catalog);
      const encoded = JSON.stringify(s.manifest, null, 2) + '\n';
      if (encoded.length > 5_000_000) throw invalid();
      const catalog = JSON.stringify(s.catalog, null, 2) + '\n';
      if (catalog.length > 3_000_000) throw invalid();
      try {
        await this.root.commit(
          [
            ...changes,
            { type: 'write', path: MANIFEST, content: encoded },
            { type: 'write', path: CATALOG, content: catalog },
            auditChange(this.env, actorId, action, target),
          ],
          'clara: organization ' + action,
          s.revision,
        );
        return result;
      } catch (e) {
        if (!isClaraError(e) || e.code !== 'CONFLICT' || retry === 2) throw e;
      }
    }
    throw conflict();
  }
  async readAudit(): Promise<AuditEvent[]> {
    const at = await this.root.version();
    const entries = await this.root.list('organization/audit');
    const recent = entries.slice(-10000);
    const all: AuditEvent[] = [];
    for (const entry of recent) {
      const file = await this.root.read(entry.path);
      if (file) all.push(JSON.parse(file.content) as AuditEvent);
    }
    if (at !== (await this.root.version())) throw conflict();
    return all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }
}
