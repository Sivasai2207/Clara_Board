import { fail } from '../errors.js';
import { isAdmin, type OrgSnapshot, type OrgUser } from './types.js';

export function activeUser(s: OrgSnapshot, id: string): OrgUser {
  const u = s.manifest.users.find((u) => u.id === id);
  if (!u || u.status !== 'ACTIVE')
    throw fail('NO_ACCESS', 'This account cannot access Clara.', 'Ask an administrator.');
  return u;
}
export function requireAdmin(u: OrgUser): void {
  if (!isAdmin(u))
    throw fail('NO_ACCESS', 'Administrator access required.', 'Ask an administrator.');
}
export function canProject(s: OrgSnapshot, u: OrgUser, pid: string): boolean {
  if (u.status !== 'ACTIVE' || !s.catalog.projects.some((p) => p.id === pid)) return false;
  const wid = s.manifest.projectWorkspaces[pid];
  return (
    isAdmin(u) ||
    s.manifest.grants.some(
      (g) =>
        g.userId === u.id &&
        ((g.scope === 'project' && g.scopeId === pid) ||
          (g.scope === 'workspace' && g.scopeId === wid && g.role === 'MANAGER')),
    )
  );
}
export function canWorkspace(s: OrgSnapshot, u: OrgUser, wid: string): boolean {
  return (
    u.status === 'ACTIVE' &&
    s.manifest.workspaces.some((w) => w.id === wid) &&
    (isAdmin(u) ||
      s.manifest.grants.some(
        (g) => g.scope === 'workspace' && g.scopeId === wid && g.userId === u.id,
      ) ||
      s.catalog.projects.some(
        (p) => s.manifest.projectWorkspaces[p.id] === wid && canProject(s, u, p.id),
      ))
  );
}
export function manageWorkspace(s: OrgSnapshot, u: OrgUser, wid: string): boolean {
  return (
    canWorkspace(s, u, wid) &&
    (isAdmin(u) ||
      s.manifest.grants.some(
        (g) =>
          g.scope === 'workspace' && g.scopeId === wid && g.userId === u.id && g.role === 'MANAGER',
      ))
  );
}
export function manageProject(s: OrgSnapshot, u: OrgUser, pid: string): boolean {
  return (
    canProject(s, u, pid) &&
    (isAdmin(u) ||
      manageWorkspace(s, u, s.manifest.projectWorkspaces[pid] ?? '') ||
      s.manifest.grants.some(
        (g) =>
          g.scope === 'project' && g.scopeId === pid && g.userId === u.id && g.role === 'MANAGER',
      ))
  );
}
export function roster(s: OrgSnapshot, pid: string): OrgUser[] {
  return s.manifest.users.filter((u) => canProject(s, u, pid));
}
