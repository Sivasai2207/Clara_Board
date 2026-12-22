/**
 * The project and its views (docs/DESIGN.md, "Layout"): a sidebar with labels at 1200 pixels
 * and wider, a rail of icons below that, and a sheet from the header's menu on a phone. The
 * same list serves all three.
 */
import { Dialog } from '../components/dialog.js';
import { ClaraIcon, KeyboardIcon, MoonIcon, SunIcon } from '../icons.js';
import type { Theme } from '../lib/theme.js';
import { useClara } from '../state/context.js';
import { organizationProject } from '../state/organization.js';
import { formatRoute } from '../state/router.js';
import type { ViewEntry } from '../views/registry.js';

const CONNECTION_WORDS = {
  connecting: 'Connecting…',
  live: 'Live',
  offline: 'Reconnecting…',
  locked: 'Locked',
  snapshot: 'Snapshot',
} as const;

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_WORDS: Record<Theme, string> = {
  system: 'Theme: as the system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};

function Nav({ views, onGo }: { views: readonly ViewEntry[]; onGo?: () => void }) {
  const { router } = useClara();
  const route = router.route.value;
  const shown = views.find((view) => view.name === route.view);
  const marked = shown?.listed === false && shown.under !== undefined ? shown.under : route.view;
  return (
    <nav class="nav" aria-label="Views">
      <ul class="nav-list">
        {views
          .filter((view) => view.listed)
          .map((view) => {
            const Icon = view.icon;
            const here = marked === view.name;
            return (
              <li key={view.name}>
                <a
                  class={here ? 'nav-item nav-item-here' : 'nav-item'}
                  href={formatRoute({ view: view.name, params: {} })}
                  aria-current={here ? 'page' : undefined}
                  onClick={onGo}
                >
                  <Icon />
                  <span class="nav-label">{view.title}</span>
                </a>
              </li>
            );
          })}
      </ul>
    </nav>
  );
}

/** Clara's website, which links to its code on GitHub. */
const CLARA_SITE = 'https://sherwinvishesh.github.io/clara/';

function Footer() {
  const { store, ui } = useClara();
  const theme = ui.theme.value;
  const connection = store.connection.value;
  return (
    <div class="sidebar-footer">
      {organizationProject() && (
        <>
          <a class="nav-item" href="/#/workspaces" title="Workspaces">
            <ClaraIcon />
            <span class="nav-label">Workspaces</span>
          </a>
          <a class="nav-item" href="/#/account" title="My account">
            <ClaraIcon />
            <span class="nav-label">Account</span>
          </a>
        </>
      )}
      <p class={`connection connection-${connection}`} role="status">
        <span class="connection-dot" aria-hidden="true" />
        <span class="nav-label">{CONNECTION_WORDS[connection]}</span>
      </p>
      <button
        type="button"
        class="nav-item"
        onClick={() => {
          ui.theme.value = NEXT_THEME[theme];
        }}
        aria-label={`${THEME_WORDS[theme]}. Change theme`}
      >
        {theme === 'dark' ? <MoonIcon /> : <SunIcon />}
        <span class="nav-label" aria-hidden="true">
          {THEME_WORDS[theme]}
        </span>
      </button>
      <button
        type="button"
        class="nav-item"
        onClick={() => {
          ui.shortcuts.value = true;
        }}
      >
        <KeyboardIcon />
        <span class="nav-label">Shortcuts</span>
      </button>
      <a
        class="nav-item"
        href={CLARA_SITE}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Clara's website, in a new tab"
      >
        <ClaraIcon />
        <span class="nav-label" aria-hidden="true">
          Clara
        </span>
      </a>
    </div>
  );
}

function Project() {
  const { store, router } = useClara();
  const config = store.board.value?.config;
  const name = config?.name ?? '';
  const inner = (
    <>
      <span class="project-mark" aria-hidden="true">
        {(config?.key ?? name).slice(0, 1).toUpperCase()}
      </span>
      <span class="project-text nav-label">
        <span class="project-name">{name}</span>
        <span class="project-key">{config?.key}</span>
      </span>
    </>
  );
  // From `clara serve`, the project's name leads to every project on this machine (D-166).
  const org = organizationProject();
  if (org)
    return (
      <a
        class="project project-link"
        href={'/#/workspaces/' + encodeURIComponent(org.workspaceId)}
        title={'Switch projects in ' + org.workspaceName}
      >
        {inner}
        <span class="visually-hidden">, switch projects</span>
      </a>
    );
  if (store.account.value?.hostedWorkspace)
    return (
      <a class="project project-link" href="/#/projects" title="Switch or manage projects">
        {inner}
        <span class="visually-hidden">, all projects</span>
      </a>
    );
  if (!store.machine.value) return <div class="project">{inner}</div>;
  const here = router.route.value.view === 'projects';
  return (
    <a
      class="project project-link"
      href={formatRoute({ view: 'projects', params: {} })}
      title="All projects on this machine"
      {...(here && { 'aria-current': 'page' })}
    >
      {inner}
      <span class="visually-hidden">, all projects</span>
    </a>
  );
}

export function Sidebar({ views }: { views: readonly ViewEntry[] }) {
  return (
    <aside class="sidebar" aria-label="Project">
      <Project />
      <Nav views={views} />
      <Footer />
    </aside>
  );
}

/** The views as a sheet, from the header's menu button on a phone. */
export function NavSheet({ views }: { views: readonly ViewEntry[] }) {
  const { ui } = useClara();
  const close = () => {
    ui.nav.value = false;
  };
  return (
    <Dialog open={ui.nav.value} label="Views" onClose={close} class="sheet">
      <div class="sheet-body">
        <Project />
        <Nav views={views} onGo={close} />
        <Footer />
      </div>
    </Dialog>
  );
}
