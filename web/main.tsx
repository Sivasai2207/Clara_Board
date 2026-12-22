/**
 * The page `clara serve` hands a browser, and the page `clara export --static` writes. Served,
 * it takes the key from the link, connects to the server it came from, and follows the board.
 * Exported, it holds a snapshot of the board and shows that, asking nothing of the network
 * (D-132). Everything here is wiring; the parts live in `state/`, `shell/` and `views/`, and an
 * app that embeds Clara wires them its own way.
 */
import { render } from 'preact';
import { SNAPSHOT_ELEMENT } from '../library/export/snapshot.js';
import { httpClient } from './client/http.js';
import { takeKey } from './client/key.js';
import { lazy } from './components/lazy.js';
import { readTheme } from './lib/theme.js';
import { App } from './shell/app.js';
import type { Clara } from './state/context.js';
import { canReadManagerBoard, organizationProject } from './state/organization.js';
import { windowRouter } from './state/router.js';
import { createStore, type Store } from './state/store.js';
import { createUi } from './state/ui.js';
import { BUILT_VIEWS, SNAPSHOT_VIEWS } from './views/index.js';

const TicketPanel = lazy(() => import('./views/ticket/panel.js').then((m) => m.TicketPanel));

/** This browser's storage, or nothing when it is switched off. */
function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The board `clara serve` follows, through the server this page came from. */
function servedStore(kept: Storage | undefined, project?: string): Store {
  const key = takeKey(location, (url) => history.replaceState(null, '', url), kept);
  // A new link pasted into this tab, after the server started again with a new key, changes
  // only what follows `#`, and a browser does not load a page again for that. Loading it again
  // here lets the lines above take the new key, with storage on or off.
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#key=')) location.reload();
  });
  return createStore(
    httpClient({
      base: new URL('./', location.href).href,
      key,
      ...(project ? { project } : {}),
      ...(organizationProject() ? { organization: true } : {}),
    }),
  );
}

/**
 * The board as the snapshot in this page holds it. Its reader comes in a chunk of its own, so a
 * served page never fetches it. The clock stands at the moment the snapshot was taken, so
 * "two days ago" means two days before then.
 */
async function snapshotStore(text: string): Promise<Store> {
  const { readSnapshot, snapshotClient, unreadableClient } = await import('./client/snapshot.js');
  const read = readSnapshot(text);
  if ('problem' in read) return createStore(unreadableClient(read.problem));
  const { at, commit } = read.snapshot;
  const moment = Date.parse(at);
  return createStore(snapshotClient(read.snapshot), {
    readOnly: { at, ...(commit !== undefined && { commit }) },
    now: () => moment,
  });
}

async function boot() {
  const kept = storage();
  const data = document.getElementById(SNAPSHOT_ELEMENT);
  const mount = document.getElementById('clara');
  let project: string | undefined;
  let organizationView: import('./views/registry.js').ViewEntry | undefined;
  let hasKey = false;
  try {
    hasKey = !!kept?.getItem('clara.key');
  } catch {}
  if (data === null && mount && !location.hash.startsWith('#key=') && !hasKey) {
    try {
      const identity = await fetch('/api/me', { cache: 'no-store' });
      if (identity.headers.get('x-clara-organization') === '1') {
        const { bootOrganization } = await import('./views/organization/boot.js');
        const context = await bootOrganization(mount, await identity.json());
        if (!context) return;
        project = context.project;
        organizationView = context.view;
      }
      // Probe only the lightweight, explicit hosted mode endpoint. Legacy and local boards
      // have no such endpoint and continue through the original store.
      const r = organizationView ? undefined : await fetch('/api/workspace', { cache: 'no-store' });
      if (r?.headers.get('x-clara-workspace') === '1') {
        const response =
          (await r.json()) as import('./views/projects/hosted-workspace.js').WorkspaceResponse;
        const selected = new URLSearchParams(location.search).get('project');
        if (response.ok && selected && response.value.projects.some((p) => p.slug === selected))
          project = selected;
        else {
          const { HostedWorkspace } = await import('./views/projects/hosted-workspace.js');
          render(<HostedWorkspace initial={response} />, mount);
          return;
        }
      }
    } catch {
      if (
        location.hostname.endsWith('.vercel.app') ||
        new URLSearchParams(location.search).has('project')
      ) {
        const { HostedWorkspace } = await import('./views/projects/hosted-workspace.js');
        render(
          <HostedWorkspace
            initial={{
              ok: false,
              error: {
                code: 'OFFLINE',
                message: 'The hosted workspace is not answering.',
                hint: 'Check your connection, or inspect the hosting function logs and retry.',
              },
            }}
          />,
          mount,
        );
        return;
      }
      /* Legacy/local connection screen remains responsible for offline retry. */
    }
  }
  const store =
    data === null ? servedStore(kept, project) : await snapshotStore(data.textContent ?? '');
  const clara: Clara = { store, router: windowRouter(), ui: createUi(readTheme(kept)) };
  clara.store.start();
  try {
    if (
      data === null &&
      'Notification' in window &&
      kept?.getItem('clara.notifications') === 'on'
    ) {
      void import('./lib/alerts.js').then((alerts) => alerts.follow(clara));
    }
  } catch {}
  if (mount !== null) {
    render(
      <App
        clara={clara}
        views={
          data === null
            ? organizationView
              ? [
                  ...BUILT_VIEWS.filter((view) =>
                    view.name === 'brain'
                      ? canReadManagerBoard()
                      : organizationProject()?.admin ||
                        !['settings', 'review', 'agents', 'plan', 'idea', 'docs'].includes(
                          view.name,
                        ),
                  ),
                  organizationView,
                ]
              : BUILT_VIEWS
            : SNAPSHOT_VIEWS
        }
        panel={TicketPanel}
        {...(kept === undefined ? {} : { storage: kept })}
        root={document.documentElement}
      />,
      mount,
    );
  }
}
await boot();
