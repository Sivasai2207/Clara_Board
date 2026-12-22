/**
 * The page around every view (docs/DESIGN.md, "Layout"): the sidebar, the header, the view,
 * and the overlays any view can open. It draws only what the store has: a screen while there
 * is no board, the board's views once there is.
 */
import { useSignalEffect } from '@preact/signals';
import type { ComponentType } from 'preact';
import { useEffect, useMemo } from 'preact/hooks';
import { Announcer, Toasts } from '../components/toasts.js';
import { tabTitle } from '../lib/format.js';
import { applyTheme } from '../lib/theme.js';
import { type Clara, ClaraContext, canChange, useClara } from '../state/context.js';
import { canReadManagerBoard } from '../state/organization.js';
import type { ViewEntry } from '../views/registry.js';
import { Header } from './header.js';
import { createKeys } from './keys.js';
import { NewTicketDialog } from './new-ticket.js';
import { Palette, PickerHost } from './palette.js';
import { Banners, Locked, NeedsUnavailable, Waiting } from './screens.js';
import { Shortcuts } from './shortcuts.js';
import { NavSheet, Sidebar } from './sidebar.js';

export interface AppProps {
  clara: Clara;
  /** The views this page has; the first is where an unknown address lands. */
  views: readonly ViewEntry[];
  /** The open ticket, over whichever view it was opened from. */
  panel?: ComponentType<{ id: string }>;
  /** Where the theme is remembered; none in an embedding that keeps its own. */
  storage?: Pick<Storage, 'setItem' | 'removeItem'>;
  /** The element whose `data-theme` the theme sets. */
  root?: HTMLElement;
}

function focusMain() {
  const main = document.getElementById('clara-main');
  main?.focus();
}

function Shell({ views: all, panel: Panel }: Pick<AppProps, 'views' | 'panel'>) {
  const clara = useClara();
  const { store, router } = clara;
  // The workspace's home is offered only on a board that is one project of a workspace.
  const inWorkspace = store.workspace.value !== undefined;
  // The machine's projects, only from a server that lists them (D-166).
  const onMachine = store.machine.value;
  const offersNeeds = canReadManagerBoard();
  const views = useMemo(
    () =>
      all.filter(
        (view) =>
          (view.workspace !== true || inWorkspace) &&
          (view.machine !== true || onMachine) &&
          (view.name !== 'needs' || offersNeeds),
      ),
    [all, inWorkspace, onMachine, offersNeeds],
  );

  useEffect(() => {
    const names = views.map((view) => view.name);
    const filtered = views.filter((view) => view.filter).map((view) => view.name);
    const handle = createKeys(clara, { views: names, filtered });
    // Before the board arrives there is nothing for a key to act on.
    const listener = (event: KeyboardEvent) => {
      if (clara.store.board.value !== undefined) handle(event);
    };
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [clara, views]);

  if (store.connection.value === 'locked') return <Locked />;
  if (store.board.value === undefined) return <Waiting />;

  const route = router.route.value;
  if (route.view === 'needs' && !offersNeeds) return <NeedsUnavailable />;
  const view = views.find((entry) => entry.name === route.view) ?? views[0];
  const View = view?.component;
  return (
    <div class="shell">
      <button type="button" class="skip-link" onClick={focusMain}>
        Skip to {view === undefined ? 'the page' : `the ${view.title} view`}
      </button>
      <Sidebar views={views} />
      <div class="shell-main">
        <Header views={views} />
        <Banners />
        <main id="clara-main" class="view" tabIndex={-1} aria-label={view?.title}>
          {View === undefined ? null : <View />}
        </main>
      </div>
      {Panel === undefined || route.ticket === undefined ? null : <Panel id={route.ticket} />}
      <Palette views={views} />
      <PickerHost />
      <Shortcuts views={views.map((entry) => entry.name)} />
      {canChange(clara) ? <NewTicketDialog /> : null}
      <NavSheet views={views} />
      <Toasts />
      <Announcer />
    </div>
  );
}

function Theme({ root, storage }: Pick<AppProps, 'root' | 'storage'>) {
  const { ui } = useClara();
  useSignalEffect(() => {
    const theme = ui.theme.value;
    if (root !== undefined) applyTheme(theme, root, storage);
  });
  return null;
}

/** The tab's title follows the tickets waiting on the person; it is put back when the page goes. */
function TabTitle() {
  const { store } = useClara();
  // First, so it keeps the title the page had before this one set it.
  useEffect(() => {
    const before = document.title;
    return () => {
      document.title = before;
    };
  }, []);
  useSignalEffect(() => {
    document.title = tabTitle(store.needsCount.value, store.board.value?.config.name);
  });
  return null;
}

export function App({ clara, views, panel, storage, root }: AppProps) {
  return (
    <ClaraContext.Provider value={clara}>
      <Theme root={root} storage={storage} />
      <TabTitle />
      <Shell views={views} panel={panel} />
    </ClaraContext.Provider>
  );
}
