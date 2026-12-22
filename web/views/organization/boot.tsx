// Vite loads the organization-only styles alongside this lazy chunk.
// @ts-expect-error CSS module is handled by Vite at build time.
import '../../styles/organization.css';
import { render } from 'preact';
import { lazy } from '../../components/lazy.js';
import { PersonIcon } from '../../icons.js';
import { configureOrganization } from '../../state/organization.js';
import { setProjectRoutePrefix } from '../../state/router.js';
import type { ViewEntry } from '../registry.js';
import {
  isScopeUnavailable,
  type OrganizationResponse,
  orgRequest,
  type ProjectCard,
  projectApi,
  projectPrefix,
  type Roster,
  type WorkspaceCard,
  workspaceApi,
} from './api.js';
import { isNativeProjectRoute, Portal, segments } from './portal.js';
import { installOrganizationIdle } from './session-idle.js';

const NativePeople = lazy(() => import('./native.js').then((m) => m.NativePeople));
const MEMBERS: ViewEntry = {
  name: 'members',
  title: 'People',
  component: NativePeople,
  icon: PersonIcon,
  filter: false,
  listed: true,
};

export async function bootOrganization(
  mount: HTMLElement,
  initial: OrganizationResponse,
): Promise<{ project: string; view: ViewEntry } | undefined> {
  if (!initial.ok) {
    render(<Portal initial={initial} />, mount);
    return;
  }
  if (initial.value.onboardingStatus === 'WAITING') {
    if (initial.value.canCompleteOnboarding) {
      try {
        const result = await fetch('/api/auth/complete-onboarding', {
          method: 'POST',
          cache: 'no-store',
        });
        const completed = (await result.json()) as { ok?: boolean; value?: boolean };
        if (result.ok && completed.ok && completed.value) {
          const identity = await fetch('/api/me', { cache: 'no-store' });
          const refreshed = (await identity.json()) as OrganizationResponse;
          if (refreshed.ok && refreshed.value.onboardingStatus !== 'WAITING') {
            return bootOrganization(mount, refreshed);
          }
        }
      } catch {
        // Keep the limited account screen and let the user retry manually.
      }
    }
    render(<Portal initial={initial} />, mount);
    return;
  }
  installOrganizationIdle(initial.value.session);
  const old = new URLSearchParams(location.search).get('project');
  const parts = segments();
  let selected: ProjectCard | undefined;
  let workspace: WorkspaceCard | undefined;
  const native = isNativeProjectRoute(location.hash);
  if (native) {
    const wid = parts[1],
      pid = parts[3];
    if (!wid || !pid) return;
    const [workspaceResult, projectResult] = await Promise.allSettled([
      orgRequest<WorkspaceCard>(workspaceApi(wid)),
      orgRequest<ProjectCard>(projectApi(wid, pid)),
    ]);
    if (workspaceResult.status === 'rejected') {
      render(
        <Portal
          initial={initial}
          blockedScope={{
            kind: isScopeUnavailable(workspaceResult.reason) ? 'workspace' : 'temporary',
          }}
        />,
        mount,
      );
      return;
    }
    workspace = workspaceResult.value;
    if (projectResult.status === 'rejected') {
      render(
        <Portal
          initial={initial}
          blockedScope={
            isScopeUnavailable(projectResult.reason)
              ? { kind: 'project', workspaceName: workspace.name }
              : { kind: 'temporary' }
          }
        />,
        mount,
      );
      return;
    }
    selected = projectResult.value;
  } else if (old) {
    try {
      const ws = await orgRequest<WorkspaceCard[]>('/api/workspaces?limit=100');
      workspace = ws.find((w) => w.projects.some((p) => p.slug === old));
      selected = workspace?.projects.find((p) => p.slug === old);
    } catch {
      /* fail closed */
    }
    if (!selected || !workspace) {
      render(<Portal initial={initial} blockedScope={{ kind: 'project' }} />, mount);
      return;
    }
  }
  if (!selected || !workspace) {
    render(<Portal initial={initial} />, mount);
    return;
  }
  const prefix = projectPrefix(workspace.id, selected.id);
  // Old v1.2 links are resolved only after an authorized scope lookup. Preserve the view and
  // filters, but move to the canonical organization route without a history entry.
  const nativeSuffix = native
    ? location.hash.slice(prefix.length).replace(/^\//, '')
    : location.hash.replace(/^#\/?/, '') || 'home';
  const suffix = (nativeSuffix || 'home').replace(/^ticket\//, 'tickets/');
  const query = new URLSearchParams(location.search);
  query.delete('project');
  const pathname = `/${query.size ? `?${query.toString()}` : ''}`;
  history.replaceState(history.state, '', `${pathname + prefix}/${suffix}`);
  let roster: Roster | undefined;
  try {
    roster = await orgRequest<Roster>(`${projectApi(workspace.id, selected.id)}/members`);
  } catch {
    /* Board authorization remains on server; no roster names on refusal. */
  }
  const actors = Object.fromEntries(
    (roster?.members ?? []).flatMap((m) => (m.actor ? [[m.actor, m.name || m.login]] : [])),
  );
  configureOrganization({
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    projectId: selected.id,
    projectName: selected.name,
    slug: selected.slug,
    admin: initial.value.admin,
    owner: initial.value.user.role === 'OWNER',
    ...(initial.value.user.legacyActor ? { legacyActor: initial.value.user.legacyActor } : {}),
    canManage: initial.value.admin || roster?.canGrant === true,
    managerBoardRead: selected.canManage === true,
    actors,
  });
  setProjectRoutePrefix(prefix);
  // Native routing stays within one explicit project; crossing a scope disposes all previous
  // store state, attachment blob caches, event streams, and in-flight fetches by reloading.
  window.addEventListener('hashchange', () => {
    if (location.hash !== prefix && !location.hash.startsWith(`${prefix}/`)) location.reload();
  });
  return { project: selected.slug, view: MEMBERS };
}
