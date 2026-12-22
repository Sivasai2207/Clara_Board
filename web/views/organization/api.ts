import { useEffect, useState } from 'preact/hooks';
import type {
  AuditEvent,
  Grant,
  OrgProject,
  OrgUser,
  ScopedRole,
  Team,
  TeamMembership,
  Workspace,
} from '../../../library/organization/types.js';
import type { OrganizationSessionWindow } from './session-idle.js';

export interface Me {
  user: OrgUser;
  organization: { id: string; name: string; timezone: string };
  admin: boolean;
  onboardingStatus?: never;
  session?: OrganizationSessionWindow;
}
export interface WaitingMe {
  onboardingStatus: 'WAITING';
  githubLogin: string;
  canCompleteOnboarding: boolean;
  admin: false;
}
export type OrganizationResponse =
  | { ok: true; value: Me | WaitingMe }
  | { ok: false; error: { code: string; message: string; hint?: string } };
export interface WorkspaceCard extends Workspace {
  projects: ProjectCard[];
  canManage: boolean;
  canCreate: boolean;
}
export interface ProjectCard extends OrgProject {
  canManage?: boolean;
}
export interface RosterMember {
  id: string;
  name: string;
  login: string;
  role: ScopedRole | 'OWNER' | 'ADMIN';
  access: 'DIRECT' | 'INHERITED';
  directRole?: ScopedRole | null;
  inherited?: boolean;
  canEditDirectRole?: boolean;
  canRemoveDirectAccess?: boolean;
  inviteExpired?: boolean;
  effective?: boolean;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  actor?: string;
}
export interface Roster {
  total: number;
  members: RosterMember[];
  canGrant: boolean;
  canGrantManager: boolean;
}
export type Candidate = Pick<RosterMember, 'id' | 'name' | 'login'>;
export type UserRow = OrgUser & { projectCount: number };
export interface ProjectAccessRow {
  id: string;
  name: string;
  key: string;
  workspaceId: string;
  workspaceName: string;
  archived: boolean;
  directRole: ScopedRole | null;
  workspaceInherited: boolean;
  accessSource: 'ORGANIZATION' | 'WORKSPACE' | null;
  effective: boolean;
  canAddDirect: boolean;
  canRemoveDirect: boolean;
}
export interface UserDetail {
  user: OrgUser;
  revision: string;
  canEditRole: boolean;
  canEditProjectAccess: boolean;
  projectAccess: ProjectAccessRow[];
  grants: Grant[];
  teams: TeamMembership[];
  projects: ProjectCard[];
  workspaces: WorkspaceCard[];
}
export type TeamRow = Team & { memberCount: number };
export interface TeamDetail {
  team: Team;
  members: (TeamMembership & { user: Pick<OrgUser, 'id' | 'name' | 'login'> })[];
}
export interface OverviewData {
  workspaces: number;
  projects: number;
  activeUsers: number;
  pendingUsers: number;
  unassignedUsers: number;
  teams: number;
  recentAudit: AuditEvent[];
}
export interface SettingsData {
  name: string;
  timezone: string;
  ownerId: string;
}
export class OrgError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}
export const isScopeUnavailable = (error: unknown) =>
  error instanceof OrgError && (error.code === 'NO_ACCESS' || error.code === 'NOT_FOUND');
export async function orgRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  opts: { signal?: AbortSignal; key?: string } = {},
): Promise<T> {
  const r = await fetch(path, {
    method,
    cache: 'no-store',
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(method !== 'GET'
      ? {
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': opts.key ?? crypto.randomUUID(),
          },
          body: JSON.stringify(body ?? {}),
        }
      : {}),
  });
  const envelope = (await r.json().catch(() => undefined)) as
    | { ok?: boolean; value?: T; error?: { message?: string; code?: string } }
    | undefined;
  if (!r.ok || envelope?.ok !== true)
    throw new OrgError(
      envelope?.error?.message ?? 'Clara could not complete this request. Try again.',
      r.status,
      envelope?.error?.code,
    );
  return envelope.value as T;
}
export function useResource<T>(path: string | undefined, refresh = 0) {
  const [state, setState] = useState<{
    key?: string;
    data?: T;
    error?: string;
    requestError?: OrgError;
  }>({});
  const [retry, setRetry] = useState(0);
  const key = path ? path + ':' + refresh + ':' + retry : '';
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let active = true;
    setState({ key });
    orgRequest<T>(path, 'GET', undefined, { signal: controller.signal }).then(
      (data) => {
        if (active) setState({ key, data });
      },
      (error) => {
        if (active)
          setState({
            key,
            error: error instanceof Error ? error.message : 'Could not load this page.',
            ...(error instanceof OrgError ? { requestError: error } : {}),
          });
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [path, key]);
  return {
    data: state.key === key ? state.data : undefined,
    error: state.key === key ? state.error : undefined,
    requestError: state.key === key ? state.requestError : undefined,
    retry: () => setRetry((n) => n + 1),
  };
}
export const encode = encodeURIComponent;
export const workspaceHref = (wid: string) => '/#/workspaces/' + encode(wid);
export const projectPrefix = (wid: string, pid: string) =>
  '#/workspaces/' + encode(wid) + '/projects/' + encode(pid);
export const projectHref = (wid: string, pid: string, view = 'home') =>
  '/' + projectPrefix(wid, pid) + '/' + view;
export const workspaceApi = (wid: string) => '/api/workspaces/' + encode(wid);
export const projectApi = (wid: string, pid: string) =>
  workspaceApi(wid) + '/projects/' + encode(pid);
