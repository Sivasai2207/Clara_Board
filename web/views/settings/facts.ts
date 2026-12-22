/**
 * The settings page's sums, apart from the page so that each is tested without a browser. A
 * list setting (people, checks) is sent whole, worked out from the settings as the board has
 * them when it is sent, so an item changed elsewhere since the page drew is not put back.
 */
import type { Account, Config } from '../../client/types.js';
import { isAgent } from '../../lib/format.js';

/** The authenticated portal exposes only these non-executable, board-local settings. */
export function mayEditOrganizationLimit(
  admin: boolean,
  actor: string | undefined,
  account: Account | undefined,
): boolean {
  return (
    admin &&
    !!actor &&
    !isAgent(actor) &&
    account?.signedIn === true &&
    account.archived === false &&
    account.canChange !== false
  );
}

export type Check = Config['checks'][number];
export type ReviewMode = Config['review']['mode'];

/** Who approves work in review, in the order the page offers it, said as what happens. */
export const REVIEW_CHOICES: readonly { mode: ReviewMode; title: string; help: string }[] = [
  {
    mode: 'human',
    title: 'People approve',
    help: 'Work in review waits for a person to approve it.',
  },
  {
    mode: 'agent',
    title: 'Agents approve too',
    help: 'A person or an agent may approve. An agent never approves its own work.',
  },
  {
    mode: 'gates',
    title: 'Passing checks approve',
    help: 'Clara approves work once every check has passed on the commit it was handed in on. A person may still approve.',
  },
];

/** The statuses a work-in-progress limit is offered for; one set by hand on another shows too. */
const LIMITED = ['todo', 'in_progress', 'blocked', 'in_review'] as const;
const STATUS_ORDER = ['backlog', 'todo', 'in_progress', 'blocked', 'in_review', 'done'];

export function limitStatuses(limits: Config['wip_limits']): string[] {
  const shown = new Set<string>(LIMITED);
  for (const status of Object.keys(limits)) shown.add(status);
  return STATUS_ORDER.filter((status) => shown.has(status));
}

/**
 * A number typed in a field: `undefined` for an empty field (back to the default, or no
 * limit), else the number, or `NaN` for anything else, which the board refuses in its words.
 */
export function numberOf(text: string): number | undefined {
  const trimmed = text.trim();
  return trimmed === '' ? undefined : Number(trimmed);
}

/** The people with one more, or `undefined` when they are on the list already. */
export function withPerson(people: readonly string[], name: string): string[] | undefined {
  if (people.includes(name)) return undefined;
  return [...people, name];
}

/** The checks with one changed, found by its name; `undefined` when it is gone. */
export function withCheck(
  checks: readonly Check[],
  name: string,
  change: Partial<Check>,
): Check[] | undefined {
  if (!checks.some((check) => check.name === name)) return undefined;
  return checks.map((check) => (check.name === name ? { ...check, ...change } : check));
}

/** Why a check by this name cannot be added, or `undefined` when it can. */
export function takenCheckName(checks: readonly Check[], name: string): string | undefined {
  const wanted = name.trim();
  if (wanted === '' || !checks.some((check) => check.name === wanted)) return undefined;
  return `There is a check called ${wanted} already.`;
}

export type OnApprove = Config['conductor']['on_approve'];
export type Route = Config['routing'][number];

/** What happens to approved work, in the order the page offers it, said as what happens. */
export const ON_APPROVE_CHOICES: readonly { how: OnApprove; title: string; help: string }[] = [
  {
    how: 'pr',
    title: 'Open a pull request',
    help: 'The branch is pushed and a pull request opened with gh, for the team to merge.',
  },
  {
    how: 'merge',
    title: 'Merge it on this machine',
    help: 'The branch is merged into the base branch in this checkout, when the checkout is on it and clean. Nothing is pushed.',
  },
  {
    how: 'none',
    title: 'Leave the branch as it is',
    help: 'The ticket is approved and done, and its branch is left for a person to land.',
  },
];

type NumberSetting = {
  [K in keyof Config['conductor']]-?: Config['conductor'][K] extends number ? K : never;
}[keyof Config['conductor']];

/** The limits on agent runs, with the bounds the board holds them to. */
export const RUN_LIMITS: readonly {
  key: NumberSetting;
  label: string;
  min: number;
  max?: number;
  step?: number | 'any';
}[] = [
  { key: 'max_parallel', label: 'Runs at once', min: 1, max: 32 },
  { key: 'max_minutes', label: 'Minutes a run', min: 1, max: 1440, step: 'any' },
  { key: 'max_turns', label: 'Turns a run', min: 1, max: 10_000 },
  { key: 'max_budget_usd', label: 'Dollars a run', min: 0.01, max: 1000, step: 'any' },
  { key: 'daily_budget_usd', label: 'Dollars a day', min: 0, step: 'any' },
  { key: 'max_attempts', label: 'Tries a ticket', min: 1, max: 10 },
];

/** The setup commands with one more, or why it cannot be added. */
export function withSetup(setup: readonly string[], command: string): string[] | string {
  const wanted = command.trim();
  if (setup.includes(wanted)) return `${wanted} is on the list already.`;
  return [...setup, wanted];
}

/**
 * The setup commands with one changed or, given `undefined`, removed, found by what it said
 * when the page drew it; `undefined` when it has changed since.
 */
export function changedSetup(
  setup: readonly string[],
  was: string,
  next: string | undefined,
): string[] | undefined {
  const index = setup.indexOf(was);
  if (index === -1) return undefined;
  const changed = [...setup];
  if (next === undefined || next.trim() === '') changed.splice(index, 1);
  else changed[index] = next.trim();
  return changed;
}

/** A routing rule as typed: no query matches every ticket, and `agent:` may be left on. */
export function routeOf(when: string, agent: string, model: string): Route {
  const query = when.trim();
  const name = agent.trim().replace(/^agent:/, '');
  const chosen = model.trim();
  return {
    ...(query === '' ? {} : { when: query }),
    agent: name,
    ...(chosen === '' ? {} : { model: chosen }),
  };
}

const sameRoute = (a: Route, b: Route) =>
  (a.when ?? '') === (b.when ?? '') && a.agent === b.agent && (a.model ?? '') === (b.model ?? '');

/**
 * The rules with one removed, or moved one place up, found by what it said when the page drew
 * it; `undefined` when it has changed since, or is first already.
 */
export function changedRoutes(
  routes: readonly Route[],
  route: Route,
  change: 'remove' | 'up',
): Route[] | undefined {
  const index = routes.findIndex((each) => sameRoute(each, route));
  if (index === -1 || (change === 'up' && index === 0)) return undefined;
  const changed = [...routes];
  const [taken] = changed.splice(index, 1);
  if (change === 'up') changed.splice(index - 1, 0, taken as Route);
  return changed;
}
