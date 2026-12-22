import { fail } from '../errors.js';
import type { Catalog, HostedProject } from '../storage/workspace.js';
export type Role = 'OWNER' | 'ADMIN' | 'USER';
export type Status = 'INVITED' | 'ACTIVE' | 'SUSPENDED';
export type ScopedRole = 'MEMBER' | 'MANAGER';
export interface OrgUser {
  id: string;
  githubId: string;
  login: string;
  name: string;
  role: Role;
  status: Status;
  authVersion: number;
  createdAt: string;
  inviteExpires?: string;
  lastLoginAt?: string;
  legacyActor?: string;
}
export interface Workspace {
  id: string;
  slug: string;
  name: string;
  description: string;
  archived: boolean;
  createdAt: string;
  createdBy: string;
}
export interface OrgProject extends HostedProject {
  workspaceId: string;
}
export interface Grant {
  scope: 'workspace' | 'project';
  scopeId: string;
  userId: string;
  role: ScopedRole;
  createdAt: string;
  grantedBy: string;
}
export interface Team {
  id: string;
  name: string;
  description: string;
  archived: boolean;
  createdAt: string;
}
export interface TeamMembership {
  teamId: string;
  userId: string;
  from: string;
  to?: string;
  primary: boolean;
}
export interface Credential {
  id: string;
  digest: string;
  userId: string;
  projectId: string;
  label: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}
export interface OrgManifest {
  version: 3;
  id: string;
  name: string;
  timezone: string;
  ownerId: string;
  users: OrgUser[];
  workspaces: Workspace[];
  projectWorkspaces: Record<string, string>;
  grants: Grant[];
  teams: Team[];
  memberships: TeamMembership[];
  credentials: Credential[];
  receipts: Record<string, { hash: string; result: unknown }>;
  createdAt: string;
}
export interface OrgSnapshot {
  revision: string;
  manifest: OrgManifest;
  catalog: Catalog;
}
export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail?: string;
}
export const MANIFEST = 'organization/manifest.json';
export function projects(s: OrgSnapshot): OrgProject[] {
  return s.catalog.projects.map((p) => {
    const workspaceId = s.manifest.projectWorkspaces[p.id];
    if (!workspaceId)
      throw fail('STORAGE_ERROR', 'Project mapping missing.', 'Review organization migration.');
    return { ...p, workspaceId };
  });
}
export function isAdmin(u: OrgUser): boolean {
  return u.status === 'ACTIVE' && (u.role === 'OWNER' || u.role === 'ADMIN');
}
export function actorId(u: OrgUser): string {
  return 'gh.' + u.githubId;
}
