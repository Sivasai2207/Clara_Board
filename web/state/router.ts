/**
 * Where the page is, in the address after `#`, so every view and every ticket can be linked,
 * reloaded and opened in a new tab without the server knowing about routes. A ticket opens
 * over the view it was opened from (`#/ticket/CLA-12`); reloaded alone, it opens over the
 * board.
 */
import { type Signal, signal } from '@preact/signals';

export const VIEWS = [
  'board',
  'agents',
  'project',
  'plan',
  'backlog',
  'sprint',
  'graph',
  'review',
  'activity',
  'idea',
  'docs',
  'insights',
  'time',
  'settings',
  'needs',
  'home',
  'brain',
  'projects',
  'members',
] as const;
export type ViewName = (typeof VIEWS)[number];

export interface Route {
  view: ViewName;
  /** The sprint the sprint view shows, when not the active one. */
  sprint?: string;
  /** The ticket open in the panel. */
  ticket?: string;
  /**
   * The view's own settings: `q` (the filter), `group`, `ticket` and `actor` for activity,
   * `days` for insights, `sprint` or `epic` for the graph, `doc` for the docs.
   */
  params: Readonly<Record<string, string>>;
}

const TICKET = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,7}$/;
const SPRINT = /^S\d{1,6}$/i;

/** A part of the address as written, when it has an escape that does not decode. */
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

let projectPrefix = '';
export function setProjectRoutePrefix(prefix: string) {
  projectPrefix = prefix;
}
export function parseRoute(hash: string, behind: Route | undefined = undefined): Route {
  const text = (
    projectPrefix && (hash === projectPrefix || hash.startsWith(projectPrefix + '/'))
      ? hash.slice(projectPrefix.length).replace(/^\//, '') || 'home'
      : hash.replace(/^#\/?/, '')
  ).replace(/^tickets\//, 'ticket/');
  const [path = '', query = ''] = text.split('?', 2);
  const parts = path.split('/').filter(Boolean).map(decodePart);
  const params: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(query)) params[key] = value;
  const [first, second] = parts;
  if (first === 'ticket' && second !== undefined && TICKET.test(second)) {
    const under = behind ?? { view: 'board', params: {} };
    return { ...under, ticket: second.toUpperCase() };
  }
  // Runs became part of Agents (D-164): an old link opens Agents at its runs.
  if (first === 'runs') return { view: 'agents', params: { show: 'runs', ...params } };
  const view = (VIEWS as readonly string[]).includes(first ?? '') ? (first as ViewName) : 'board';
  const route: Route = { view, params };
  if (view === 'sprint' && second !== undefined && SPRINT.test(second)) {
    route.sprint = second.toUpperCase();
  }
  return route;
}

export function formatRoute(route: Omit<Route, 'ticket'> & { ticket?: string }): string {
  if (route.ticket !== undefined)
    return projectPrefix
      ? `${projectPrefix}/tickets/${encodeURIComponent(route.ticket)}`
      : `#/ticket/${encodeURIComponent(route.ticket)}`;
  const path =
    route.view === 'sprint' && route.sprint !== undefined ? `sprint/${route.sprint}` : route.view;
  // A slash and a colon may stand in a query as they are (RFC 3986), so `?doc=page/conventions`,
  // `?q=status:todo` and `?at=2026-11-12T15:04:09Z` read as they were written.
  const query = new URLSearchParams(
    Object.entries(route.params).filter(([, value]) => value !== ''),
  )
    .toString()
    .replaceAll('%2F', '/')
    .replaceAll('%3A', ':');
  return `${projectPrefix || '#'}/${path}${query === '' ? '' : `?${query}`}`;
}

interface Place {
  hash: string;
}

export interface Router {
  route: Signal<Route>;
  /** Goes to a view, keeping history. */
  go(route: Omit<Route, 'ticket'>): void;
  /** Changes the current view's settings without a new history entry. */
  setParams(params: Record<string, string>): void;
  openTicket(id: string): void;
  closeTicket(): void;
  stop(): void;
}

export function createRouter(
  place: Place & { assign(hash: string): void; replace(hash: string): void },
  listen: (on: () => void) => () => void,
): Router {
  const route = signal(parseRoute(place.hash));
  // The view a ticket was opened over, so closing the ticket goes back to it.
  let behind: Route =
    route.value.ticket === undefined ? route.value : { view: 'board', params: {} };

  const unlisten = listen(() => {
    const next = parseRoute(place.hash, behind);
    if (next.ticket === undefined) behind = next;
    route.value = next;
  });

  return {
    route,
    go(next) {
      place.assign(formatRoute(next));
    },
    setParams(params) {
      const current = route.value;
      const next: Route = { view: current.view, params: { ...current.params, ...params } };
      if (current.sprint !== undefined) next.sprint = current.sprint;
      for (const [key, value] of Object.entries(params)) {
        if (value === '') delete (next.params as Record<string, string>)[key];
      }
      behind = next;
      if (current.ticket === undefined) place.replace(formatRoute(next));
      route.value = current.ticket === undefined ? next : { ...next, ticket: current.ticket };
    },
    openTicket(id) {
      place.assign(formatRoute({ ...behind, ticket: id }));
    },
    closeTicket() {
      place.assign(formatRoute(behind));
    },
    stop: unlisten,
  };
}

/** The router for a page's own address bar. */
export function windowRouter(): Router {
  return createRouter(
    {
      get hash() {
        return window.location.hash;
      },
      assign(hash) {
        if (window.location.hash !== hash) window.location.hash = hash;
      },
      replace(hash) {
        window.history.replaceState(window.history.state, '', hash);
      },
    },
    (on) => {
      window.addEventListener('hashchange', on);
      return () => window.removeEventListener('hashchange', on);
    },
  );
}
