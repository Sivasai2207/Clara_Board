/** Organization administration. All mutations run within the caller's revision-bound OrgStore transaction. */
import { z } from 'zod';
import type { Env } from '../env.js';
import { fail } from '../errors.js';
import { parseConfig, serializeConfig } from '../format/config.js';
import { loadLog } from '../log/log.js';
import { execute } from '../ops/engine.js';
import { projectInit } from '../ops/project.js';
import { timeSettings } from '../ops/time.js';
import { memoryStorage } from '../storage/memory.js';
import type { Change, Storage } from '../storage/types.js';
import { projectRoot } from '../storage/workspace.js';
import { foldTime, validDate } from '../time/model.js';
import { canProject, canWorkspace, manageProject, manageWorkspace, requireAdmin } from './authz.js';
import {
  actorId,
  isAdmin,
  type OrgProject,
  type OrgSnapshot,
  type OrgUser,
  projects,
  type ScopedRole,
  type Team,
  type Workspace,
} from './types.js';

const hint = 'Review the details and try again.';
export const invalid = (message: string): never => {
  throw fail('INVALID_INPUT', message, hint);
};
export const forbidden = (message = 'You do not have permission to do this.'): never => {
  throw fail('NO_ACCESS', message, 'Ask your organization administrator.');
};
export const missing = (): never => {
  throw fail('NOT_FOUND', 'Resource not found.', 'Return to your authorized workspace list.');
};
const conflict = (message: string): never => {
  throw fail('CONFLICT', message, 'Refresh and retry.');
};
export const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  if (!result.success)
    return invalid(
      result.error.issues
        .map((i) => `${i.path.join('.') || 'request'}: ${i.message}`)
        .join('; ')
        .slice(0, 350),
    );
  return result.data;
};
export const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (s) =>
      ![...s].some((c) => {
        const n = c.charCodeAt(0);
        return n < 32 || n === 127 || c === '�';
      }),
  );
const descriptionSchema = z.string().trim().max(1000);
export const tzSchema = z
  .string()
  .max(100)
  .refine((s) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: s });
      return true;
    } catch {
      return false;
    }
  });
export const loginSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/);
export const idSchema = z.string().uuid();
export const createWorkspaceSchema = z.strictObject({
  name: nameSchema,
  description: descriptionSchema.default(''),
});
export const editWorkspaceSchema = z.strictObject({
  name: nameSchema.optional(),
  description: descriptionSchema.optional(),
  archived: z.boolean().optional(),
});
export const createProjectSchema = z.strictObject({
  name: nameSchema,
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,7}$/),
  timezone: tzSchema.optional(),
  request_id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{8,128}$/)
    .optional(),
});
export const editProjectSchema = z.strictObject({
  name: nameSchema.optional(),
  archived: z.boolean().optional(),
  revision: z.number().int().positive().optional(),
});
export const inviteSchema = z.strictObject({
  githubLogin: loginSchema,
  role: z.enum(['USER', 'ADMIN']).default('USER'),
  projectIds: z.array(idSchema).max(100).default([]),
  workspaceIds: z.array(idSchema).max(100).default([]),
  requireNew: z.boolean().default(false),
});
export const editUserSchema = z.strictObject({
  role: z.enum(['USER', 'ADMIN']).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  revision: z.string().min(1).max(256).optional(),
  projectAccess: z
    .strictObject({ add: z.array(idSchema).max(100), remove: z.array(idSchema).max(100) })
    .optional(),
});
export const grantSchema = z.strictObject({ role: z.enum(['MEMBER', 'MANAGER']) });
export const revokeSchema = z.strictObject({ cascade: z.boolean().default(false) });
export const createTeamSchema = createWorkspaceSchema;
export const editTeamSchema = editWorkspaceSchema;
const day = z.string().refine(validDate);
export const membershipSchema = z
  .strictObject({ from: day, to: day.optional(), primary: z.boolean().default(true) })
  .refine((x) => !x.to || x.from < x.to);
const endMembershipSchema = z.strictObject({ effectiveTo: day, expectedFrom: day.optional() });
export const settingsSchema = z.strictObject({
  name: nameSchema.optional(),
  timezone: tzSchema.optional(),
});
const now = (env: Env) => env.clock.now().toISOString();
const pendingInvite = (u: OrgUser, at: string) =>
  u.status === 'INVITED' && !!u.inviteExpires && u.inviteExpires > at;
const canSetDirectGrant = (u: OrgUser, actor: OrgUser, at: string) =>
  u.status === 'ACTIVE' || (isAdmin(actor) && pendingInvite(u, at));

export function lookupUser(s: OrgSnapshot, id: string): OrgUser {
  return s.manifest.users.find((u) => u.id === id) ?? missing();
}
export function findWorkspace(s: OrgSnapshot, id: string): Workspace {
  return s.manifest.workspaces.find((w) => w.id === id) ?? missing();
}
export function findProject(s: OrgSnapshot, wid: string, pid: string): OrgProject {
  return projects(s).find((p) => p.id === pid && p.workspaceId === wid) ?? missing();
}
export function findTeam(s: OrgSnapshot, id: string): Team {
  return s.manifest.teams.find((t) => t.id === id) ?? missing();
}
export function scopeWorkspace(s: OrgSnapshot, u: OrgUser, wid: string): Workspace {
  const w = findWorkspace(s, wid);
  if (!canWorkspace(s, u, wid)) return missing();
  return w;
}
export function scopeProject(s: OrgSnapshot, u: OrgUser, wid: string, pid: string): OrgProject {
  const p = findProject(s, wid, pid);
  if (!canProject(s, u, pid)) return missing();
  return p;
}
const slug = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-$/, '');
function uniqueSlug(name: string, used: Set<string>, fallback: string) {
  const base = slug(name) || fallback;
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}
export function viewProject(s: OrgSnapshot, u: OrgUser, p: OrgProject) {
  return {
    ...p,
    canManage: manageProject(s, u, p.id),
    canChange: !p.archived && !findWorkspace(s, p.workspaceId).archived,
  };
}
export function viewWorkspace(s: OrgSnapshot, u: OrgUser, w: Workspace) {
  return {
    ...w,
    canManage: manageWorkspace(s, u, w.id),
    canCreate: isAdmin(u) && !w.archived,
    projects: projects(s)
      .filter((p) => p.workspaceId === w.id && canProject(s, u, p.id))
      .map((p) => viewProject(s, u, p)),
  };
}
export function visibleWorkspaces(s: OrgSnapshot, u: OrgUser) {
  return s.manifest.workspaces
    .filter((w) => canWorkspace(s, u, w.id))
    .map((w) => viewWorkspace(s, u, w));
}
export function addWorkspace(
  s: OrgSnapshot,
  u: OrgUser,
  env: Env,
  input: z.infer<typeof createWorkspaceSchema>,
) {
  requireAdmin(u);
  if (s.manifest.workspaces.length >= 100) return invalid('Workspace limit reached.');
  const workspace: Workspace = {
    id: crypto.randomUUID(),
    slug: uniqueSlug(input.name, new Set(s.manifest.workspaces.map((w) => w.slug)), 'workspace'),
    name: input.name,
    description: input.description,
    archived: false,
    createdAt: now(env),
    createdBy: u.id,
  };
  s.manifest.workspaces.push(workspace);
  return { result: viewWorkspace(s, u, workspace) };
}
function subStorage(root: Storage, prefix: string): Storage {
  return {
    kind: root.kind,
    read: (p) => root.read(`${prefix}/${p}`),
    readBytes: (p) => root.readBytes(`${prefix}/${p}`),
    version: () => root.version(),
    list: async (p) =>
      (await root.list(prefix + (p ? `/${p}` : ''))).map((e) => ({
        ...e,
        path: e.path.slice(prefix.length + 1),
      })),
    commit: () => {
      throw new Error('read-only scoped storage');
    },
  };
}
async function ensureNoTimers(root: Storage, p: OrgProject) {
  const log = await loadLog(subStorage(root, projectRoot(p.slug)));
  if (log.problems.length || foldTime(log.events).timers.length)
    return conflict('Resolve active or pending timers and activity-log issues before archiving.');
}
export async function editWorkspace(
  s: OrgSnapshot,
  u: OrgUser,
  root: Storage,
  wid: string,
  input: z.infer<typeof editWorkspaceSchema>,
) {
  requireAdmin(u);
  const w = findWorkspace(s, wid);
  if (input.archived === true && !w.archived)
    for (const p of projects(s).filter((p) => p.workspaceId === wid)) await ensureNoTimers(root, p);
  Object.assign(w, input);
  return { result: viewWorkspace(s, u, w) };
}
export async function addProject(
  s: OrgSnapshot,
  u: OrgUser,
  root: Storage,
  env: Env,
  wid: string,
  input: z.infer<typeof createProjectSchema>,
) {
  requireAdmin(u);
  const w = findWorkspace(s, wid);
  if (w.archived) return forbidden('Restore this workspace before creating projects.');
  if (s.catalog.projects.length >= 100) return invalid('Project limit reached.');
  // Keys are unique within a workspace. Global slug aliases remain unique for legacy URLs.
  if (projects(s).some((p) => p.workspaceId === wid && p.key === input.key))
    return conflict('This project key is already in use in this workspace.');
  const used = new Set([
    ...s.catalog.projects.map((p) => p.slug),
    'api',
    'assets',
    'projects',
    'workspace',
    'auth',
    'mcp',
    'new',
    'admin',
  ]);
  const projectSlug = uniqueSlug(input.name, used, `${input.key.toLowerCase()}-project`);
  const prefix = projectRoot(projectSlug);
  if ((await root.list(prefix)).length || (await root.read(`${prefix}/config.json`)))
    return conflict('Project data already exists at this path.');
  const id = crypto.randomUUID();
  const p = {
    id,
    slug: projectSlug,
    name: input.name,
    key: input.key,
    archived: false,
    createdAt: now(env),
    revision: 1,
  };
  const storage = memoryStorage(),
    session = { storage, env };
  await execute(projectInit, session, actorId(u), {
    key: input.key,
    name: input.name,
    people: [actorId(u)],
  });
  await execute(timeSettings, session, actorId(u), {
    timezone: input.timezone ?? s.manifest.timezone,
    target: null,
    request_id: input.request_id ?? crypto.randomUUID(),
  });
  const changes: Change[] = Object.entries(storage.snapshot()).map(([path, content]) => ({
    type: 'write',
    path: `${prefix}/${path}`,
    content,
    ifTag: null,
  }));
  s.catalog.projects.push(p);
  s.manifest.projectWorkspaces[id] = wid;
  return { result: viewProject(s, u, { ...p, workspaceId: wid }), changes };
}
export async function editProject(
  s: OrgSnapshot,
  u: OrgUser,
  root: Storage,
  wid: string,
  pid: string,
  input: z.infer<typeof editProjectSchema>,
) {
  requireAdmin(u);
  const p = findProject(s, wid, pid),
    w = findWorkspace(s, wid);
  const native = s.catalog.projects.find((q) => q.id === pid) ?? missing();
  if (input.revision !== undefined && input.revision !== p.revision)
    return conflict('Project settings changed.');
  if (w.archived && input.archived !== true) return forbidden('Restore the workspace first.');
  const changes: Change[] = [];
  if (input.archived === true && !p.archived) await ensureNoTimers(root, p);
  if (input.name !== undefined && input.name !== p.name) {
    if (p.archived && input.archived !== false)
      return forbidden('Restore the project before renaming.');
    const file = await root.read(`${projectRoot(p.slug)}/config.json`);
    if (!file)
      throw fail(
        'STORAGE_ERROR',
        'Project config is missing.',
        'Restore the project from a verified backup.',
      );
    const config = parseConfig(file.content);
    if (config.name !== p.name || config.key !== p.key)
      return conflict('Project catalog and configuration disagree.');
    changes.push({
      type: 'write',
      path: file.path,
      content: serializeConfig({ ...config, name: input.name }),
      ifTag: file.tag,
    });
    native.name = input.name;
  }
  if (input.archived !== undefined) native.archived = input.archived;
  native.revision++;
  return { result: viewProject(s, u, { ...native, workspaceId: wid }), changes };
}

export function inviteUser(
  s: OrgSnapshot,
  u: OrgUser,
  env: Env,
  identity: { id: string; login: string; name: string },
  input: z.infer<typeof inviteSchema>,
) {
  requireAdmin(u);
  if (!/^[1-9][0-9]{0,19}$/.test(identity.id) || !loginSchema.safeParse(identity.login).success)
    return invalid('GitHub did not return a valid account identity.');
  const existing = s.manifest.users.find((x) => x.githubId === identity.id);
  if (existing && input.requireNew)
    return conflict('Account already exists. Open Organization People to manage or renew it.');
  const canReinvite =
    existing &&
    existing.inviteExpires !== undefined &&
    (existing.status === 'SUSPENDED' ||
      (existing.status === 'INVITED' && existing.inviteExpires <= now(env)));
  if (existing && (!canReinvite || protectedPerson(s, u, existing)))
    return conflict(
      'This GitHub identity already has an account. Manage its existing invitation or role.',
    );
  const workspaces = [...new Set(input.workspaceIds)].map((id) => findWorkspace(s, id));
  const items = [...new Set(input.projectIds)].map(
    (id) => projects(s).find((p) => p.id === id) ?? missing(),
  );
  if (
    workspaces.some((w) => w.archived) ||
    items.some((p) => p.archived || findWorkspace(s, p.workspaceId).archived)
  )
    return forbidden('Cannot assign archived scopes.');
  if (!existing && s.manifest.users.length >= 500)
    return invalid('Organization accounts limit reached.');
  const target: OrgUser = {
    id: existing?.id ?? crypto.randomUUID(),
    githubId: identity.id,
    login: identity.login,
    name: identity.name.trim().slice(0, 120) || identity.login,
    role: input.role,
    status: 'INVITED',
    authVersion: (existing?.authVersion ?? 0) + 1,
    createdAt: existing?.createdAt ?? now(env),
    inviteExpires: new Date(env.clock.now().getTime() + 7 * 86400_000).toISOString(),
  };
  if (existing) {
    s.manifest.users = s.manifest.users.map((p) => (p.id === existing.id ? target : p));
    s.manifest.grants = s.manifest.grants.filter((g) => g.userId !== existing.id);
  } else s.manifest.users.push(target);
  for (const w of workspaces)
    s.manifest.grants.push({
      scope: 'workspace',
      scopeId: w.id,
      userId: target.id,
      role: 'MEMBER',
      createdAt: now(env),
      grantedBy: u.id,
    });
  for (const p of items)
    s.manifest.grants.push({
      scope: 'project',
      scopeId: p.id,
      userId: target.id,
      role: 'MEMBER',
      createdAt: now(env),
      grantedBy: u.id,
    });
  return { result: target };
}
function protectedPerson(s: OrgSnapshot, actor: OrgUser, target: OrgUser): boolean {
  return target.id === s.manifest.ownerId || target.role === 'OWNER' || target.id === actor.id;
}

export function personAccess(s: OrgSnapshot, actor: OrgUser, target: OrgUser, env: Env) {
  const editable = isAdmin(actor) && !protectedPerson(s, actor, target);
  const canSetDirect = canSetDirectGrant(target, actor, now(env));
  const grants = s.manifest.grants.filter((g) => g.userId === target.id);
  const direct = new Map(
    grants.filter((g) => g.scope === 'project').map((g) => [g.scopeId, g.role]),
  );
  const managed = new Set(
    grants.filter((g) => g.scope === 'workspace' && g.role === 'MANAGER').map((g) => g.scopeId),
  );
  const workspaces = new Map(s.manifest.workspaces.map((w) => [w.id, w]));
  const projectAccess = projects(s)
    .map((p) => {
      const workspace = workspaces.get(p.workspaceId);
      const archived = p.archived || !!workspace?.archived;
      const directRole = direct.get(p.id) ?? null;
      const workspaceInherited = managed.has(p.workspaceId);
      return {
        id: p.id,
        name: p.name,
        key: p.key,
        workspaceId: p.workspaceId,
        workspaceName: workspace?.name ?? 'Workspace',
        archived,
        directRole,
        workspaceInherited,
        accessSource:
          target.role !== 'USER'
            ? ('ORGANIZATION' as const)
            : workspaceInherited
              ? ('WORKSPACE' as const)
              : null,
        effective: canProject(s, target, p.id),
        canAddDirect: editable && canSetDirect && !archived && directRole === null,
        canRemoveDirect: editable && directRole !== null,
      };
    })
    .sort(
      (a, b) =>
        a.workspaceName.localeCompare(b.workspaceName) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  return {
    revision: s.revision,
    canEditRole: editable,
    canEditProjectAccess: editable,
    projectAccess,
  };
}

export function editUser(
  s: OrgSnapshot,
  u: OrgUser,
  env: Env,
  id: string,
  input: z.infer<typeof editUserSchema>,
) {
  requireAdmin(u);
  const target = lookupUser(s, id);
  if (protectedPerson(s, u, target))
    return forbidden('The super admin and your own organization account are protected.');
  if (input.projectAccess && input.revision === undefined)
    return invalid('Refresh the account before changing project access.');
  if (input.revision !== undefined && input.revision !== s.revision)
    return conflict('Organization access changed. Close the editor and reload the latest access.');
  if (target.status === 'INVITED' && input.status === 'ACTIVE')
    return forbidden('The invited GitHub identity must sign in to activate.');
  if (
    target.status === 'SUSPENDED' &&
    target.inviteExpires !== undefined &&
    input.status === 'ACTIVE'
  )
    return forbidden('The account has not verified the invitation.');
  const role = input.role ?? target.role;
  const status = input.status ?? target.status;
  const { add, remove } = input.projectAccess ?? { add: [], remove: [] };
  const removed = new Set(remove);
  if (new Set([...add, ...remove]).size !== add.length + remove.length)
    return invalid('Each project may appear only once per access change.');
  const catalog = new Map(projects(s).map((p) => [p.id, p]));
  for (const pid of [...add, ...remove]) if (!catalog.has(pid)) return missing();
  if (add.length && !canSetDirectGrant({ ...target, status }, u, now(env)))
    return forbidden('Choose an active user or renew the invitation in Organization People.');
  for (const pid of add) {
    const p = catalog.get(pid) ?? missing();
    if (p.archived || findWorkspace(s, p.workspaceId).archived)
      return forbidden('Cannot assign archived scopes.');
  }

  if (role !== target.role || status !== target.status) target.authVersion++;
  target.role = role;
  target.status = status;
  if (removed.size)
    s.manifest.grants = s.manifest.grants.filter(
      (g) => !(g.userId === id && g.scope === 'project' && removed.has(g.scopeId)),
    );
  for (const pid of add)
    if (
      !s.manifest.grants.some((g) => g.userId === id && g.scope === 'project' && g.scopeId === pid)
    )
      s.manifest.grants.push({
        userId: id,
        scope: 'project',
        scopeId: pid,
        role: 'MEMBER',
        createdAt: now(env),
        grantedBy: u.id,
      });
  // Suspension ends existing delegated credentials; reactivation never revives an old bearer.
  for (const c of s.manifest.credentials)
    if (
      c.userId === target.id &&
      !c.revokedAt &&
      (target.status !== 'ACTIVE' || !canProject(s, target, c.projectId))
    )
      c.revokedAt = now(env);
  return { result: target };
}
export function revokeInvite(s: OrgSnapshot, u: OrgUser, id: string) {
  requireAdmin(u);
  const target = lookupUser(s, id);
  if (protectedPerson(s, u, target)) return forbidden();
  if (target.status !== 'INVITED') return conflict('Only pending invitations can be revoked.');
  target.status = 'SUSPENDED';
  target.authVersion++;
  return { result: target };
}

export function mayGrant(s: OrgSnapshot, u: OrgUser, scope: 'workspace' | 'project', id: string) {
  if (scope === 'workspace') {
    const w = scopeWorkspace(s, u, id);
    return !w.archived && manageWorkspace(s, u, id);
  }
  const p = projects(s).find((p) => p.id === id) ?? missing();
  scopeProject(s, u, p.workspaceId, id);
  return !p.archived && !findWorkspace(s, p.workspaceId).archived && manageProject(s, u, id);
}
function managesGrantScope(s: OrgSnapshot, u: OrgUser, scope: 'workspace' | 'project', id: string) {
  return scope === 'workspace' ? manageWorkspace(s, u, id) : manageProject(s, u, id);
}

function grantTargetDenial(s: OrgSnapshot, u: OrgUser, target: OrgUser): string | undefined {
  if (target.id === s.manifest.ownerId || target.role === 'OWNER')
    return 'The super admin account is protected.';
  if (!isAdmin(u)) {
    if (target.role !== 'USER') return 'You do not have permission to do this.';
    if (target.id === u.id) return 'A manager cannot modify their own grant.';
  }
  return undefined;
}

function managerGrantDenial(
  u: OrgUser,
  oldRole: ScopedRole | undefined,
  newRole: ScopedRole | null,
): string | undefined {
  if ((oldRole === 'MANAGER' || newRole === 'MANAGER') && !isAdmin(u))
    return 'Only an organization administrator may modify manager grants.';
  return undefined;
}

export function changeGrant(
  s: OrgSnapshot,
  u: OrgUser,
  env: Env,
  scope: 'workspace' | 'project',
  id: string,
  uid: string,
  role: ScopedRole | null,
  cascade = false,
) {
  if (role === null) {
    if (!managesGrantScope(s, u, scope, id)) return forbidden();
  } else if (!mayGrant(s, u, scope, id)) return forbidden();
  const target = lookupUser(s, uid);
  // Global administrators have inherited access and cannot be modified through scoped grants by scoped managers.
  const targetDenial = grantTargetDenial(s, u, target);
  if (targetDenial) return forbidden(targetDenial);
  if (role !== null && !canSetDirectGrant(target, u, now(env)))
    return forbidden('Choose an active user or renew the invitation in Organization People.');
  const old = s.manifest.grants.find(
    (g) => g.scope === scope && g.scopeId === id && g.userId === uid,
  );
  const managerDenial = managerGrantDenial(u, old?.role, role);
  if (managerDenial) return forbidden(managerDenial);
  if (role === null) {
    // Workspace revocation is direct only unless explicitly requested and confirmed.
    if (scope === 'workspace' && cascade) {
      const subprojects = new Set(
        projects(s)
          .filter((p) => p.workspaceId === id)
          .map((p) => p.id),
      );
      const inherited = s.manifest.grants.filter(
        (g) => g.scope === 'project' && subprojects.has(g.scopeId) && g.userId === uid,
      );
      if (inherited.some((g) => g.role === 'MANAGER') && !isAdmin(u))
        return forbidden('Only an administrator may revoke manager grants.');
      s.manifest.grants = s.manifest.grants.filter((g) => !inherited.includes(g));
    }
    s.manifest.grants = s.manifest.grants.filter((g) => g !== old);
    for (const c of s.manifest.credentials)
      if (c.userId === target.id && !c.revokedAt && !canProject(s, target, c.projectId))
        c.revokedAt = now(env);
    return { result: { revoked: !!old, cascade } };
  }
  if (old) old.role = role;
  else
    s.manifest.grants.push({
      scope,
      scopeId: id,
      userId: uid,
      role,
      createdAt: now(env),
      grantedBy: u.id,
    });
  // Demotion of a workspace manager can remove inherited project access.
  if (target.status === 'ACTIVE')
    for (const c of s.manifest.credentials)
      if (c.userId === target.id && !c.revokedAt && !canProject(s, target, c.projectId))
        c.revokedAt = now(env);
  return { result: { scope, scopeId: id, userId: uid, role } };
}

export function rosterView(
  s: OrgSnapshot,
  u: OrgUser,
  scope: 'workspace' | 'project',
  id: string,
  env: Env,
) {
  const at = now(env);
  const canGrant = mayGrant(s, u, scope, id);
  const managesScope = managesGrantScope(s, u, scope, id);
  const ownOnly = scope === 'workspace' && !managesScope;
  const list = (ownOnly ? [u] : s.manifest.users).filter(
    (p) =>
      (p.status === 'ACTIVE' &&
        (scope === 'workspace' ? canWorkspace(s, p, id) : canProject(s, p, id))) ||
      (p.status === 'INVITED' &&
        scope === 'project' &&
        isAdmin(u) &&
        s.manifest.grants.some((g) => g.scope === scope && g.scopeId === id && g.userId === p.id)),
  );
  const members = list.map((p) => {
    const grant = s.manifest.grants.find(
      (g) => g.scope === scope && g.scopeId === id && g.userId === p.id,
    );
    const inheritsProjectAccess =
      scope === 'project' && manageWorkspace(s, p, s.manifest.projectWorkspaces[id] ?? '');
    const canManageDirect =
      !!grant && !grantTargetDenial(s, u, p) && !managerGrantDenial(u, grant.role, null);
    const alternateRole = grant?.role === 'MANAGER' ? 'MEMBER' : 'MANAGER';
    return {
      id: p.id,
      name: p.name,
      login: p.login,
      actor: actorId(p),
      role: isAdmin(p) ? p.role : inheritsProjectAccess ? 'MANAGER' : (grant?.role ?? 'MEMBER'),
      directRole: grant?.role ?? null,
      access: grant ? 'DIRECT' : 'INHERITED',
      inherited: !grant || inheritsProjectAccess || isAdmin(p),
      canEditDirectRole:
        canGrant &&
        canManageDirect &&
        canSetDirectGrant(p, u, at) &&
        !managerGrantDenial(u, grant?.role, alternateRole),
      canRemoveDirectAccess: managesScope && canManageDirect,
      status: p.status,
      inviteExpired: p.status === 'INVITED' && !pendingInvite(p, at),
      effective: p.status === 'ACTIVE',
    };
  });
  return { members, canGrant, canGrantManager: canGrant && isAdmin(u) };
}
export function candidates(
  s: OrgSnapshot,
  u: OrgUser,
  scope: 'workspace' | 'project',
  id: string,
  login: string,
  env: Env,
) {
  const at = now(env);
  if (!mayGrant(s, u, scope, id)) return forbidden();
  return s.manifest.users
    .filter(
      (p) =>
        (p.status === 'ACTIVE' || (scope === 'project' && isAdmin(u) && pendingInvite(p, at))) &&
        p.login.toLowerCase() === login.toLowerCase() &&
        !grantTargetDenial(s, u, p),
    )
    .map((p) => ({ id: p.id, name: p.name, login: p.login }));
}

export function addTeam(
  s: OrgSnapshot,
  u: OrgUser,
  env: Env,
  input: z.infer<typeof createTeamSchema>,
) {
  requireAdmin(u);
  if (s.manifest.teams.length >= 100) return invalid('Team limit reached.');
  if (
    s.manifest.teams.some((t) => !t.archived && t.name.toLowerCase() === input.name.toLowerCase())
  )
    return conflict('A team with this name already exists.');
  const team: Team = {
    id: crypto.randomUUID(),
    name: input.name,
    description: input.description,
    archived: false,
    createdAt: now(env),
  };
  s.manifest.teams.push(team);
  return { result: team };
}
export function editTeam(
  s: OrgSnapshot,
  u: OrgUser,
  id: string,
  input: z.infer<typeof editTeamSchema>,
) {
  requireAdmin(u);
  const team = findTeam(s, id);
  const name = input.name ?? team.name,
    archived = input.archived ?? team.archived;
  if (
    !archived &&
    s.manifest.teams.some(
      (t) => t.id !== id && !t.archived && t.name.toLowerCase() === name.toLowerCase(),
    )
  )
    return conflict('A team with this name already exists.');
  Object.assign(team, input);
  return { result: team };
}
export function addMembership(
  s: OrgSnapshot,
  u: OrgUser,
  teamId: string,
  userId: string,
  input: z.infer<typeof membershipSchema>,
) {
  requireAdmin(u);
  const team = findTeam(s, teamId);
  const target = lookupUser(s, userId);
  if (team.archived || target.status !== 'ACTIVE')
    return forbidden('Choose an active team and user.');
  const overlaps = s.manifest.memberships.some(
    (m) =>
      m.userId === userId &&
      (m.teamId === teamId || (m.primary && input.primary)) &&
      input.from < (m.to ?? '9999-12-31') &&
      m.from < (input.to ?? '9999-12-31'),
  );
  if (overlaps) return conflict('Effective dates overlap an existing team or primary membership.');
  const m = { teamId, userId, ...input };
  s.manifest.memberships.push(m);
  return { result: m };
}
export function endMembership(
  s: OrgSnapshot,
  u: OrgUser,
  teamId: string,
  userId: string,
  raw: unknown,
) {
  requireAdmin(u);
  findTeam(s, teamId);
  lookupUser(s, userId);
  const history = s.manifest.memberships.filter((m) => m.teamId === teamId && m.userId === userId);
  if (!history.length) return missing();
  const { effectiveTo: to, expectedFrom } = parse(endMembershipSchema, raw);
  const open = history.find((m) => !m.to);
  // A pinned form can only close the still-open row it displayed, including after a CAS retry.
  if (expectedFrom !== undefined && (!open || open.from !== expectedFrom))
    return conflict(
      'This membership changed. Close this form and reload the team before trying again.',
    );
  const m =
    expectedFrom !== undefined
      ? open
      : history.find((row) => row.from < to && (!row.to || row.to >= to));
  if (open && (!m || m === open) && to <= open.from)
    return invalid(`The first inactive date must be after ${open.from}.`);
  if (!m) return missing();
  m.to = to;
  return { result: m };
}
