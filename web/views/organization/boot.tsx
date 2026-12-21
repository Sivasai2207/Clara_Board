// Vite loads the organization-only styles alongside this lazy chunk.
// @ts-expect-error CSS module is handled by Vite at build time.
import '../../styles/organization.css';
import { render } from 'preact';
import { lazy } from '../../components/lazy.js';
import { RunsIcon } from '../../icons.js';
import { configureOrganization } from '../../state/organization.js';
import { setProjectRoutePrefix } from '../../state/router.js';
import type { ViewEntry } from '../registry.js';
import {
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

const NativePeople = lazy(() => import('./native.js').then((m) => m.NativePeople));
const MEMBERS: ViewEntry = {
  name: 'members',
  title: 'People',
  component: NativePeople,
  icon: RunsIcon,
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
  const old = new URLSearchParams(location.search).get('project');
  const parts = segments();
  let selected: ProjectCard | undefined;
  let workspace: WorkspaceCard | undefined;
  const native = isNativeProjectRoute(location.hash);
  if (native) {
    try {
      const wid = parts[1],
        pid = parts[3];
      if (!wid || !pid) throw Error('Missing project scope.');
      [workspace, selected] = await Promise.all([
        orgRequest<WorkspaceCard>(workspaceApi(wid)),
        orgRequest<ProjectCard>(projectApi(wid, pid)),
      ]);
    } catch {
      render(<Portal initial={initial} blockedProject />, mount);
      return;
    }
  } else if (old) {
    try {
      const ws = await orgRequest<WorkspaceCard[]>('/api/workspaces?limit=100');
      workspace = ws.find((w) => w.projects.some((p) => p.slug === old));
      selected = workspace?.projects.find((p) => p.slug === old);
    } catch {
      /* fail closed */
    }
    if (!selected || !workspace) {
      render(<Portal initial={initial} blockedProject />, mount);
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
