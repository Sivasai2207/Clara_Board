import { describe, expect, it } from 'vitest';
import { parseConfig, serializeConfig } from '../../../library/format/config.js';
import { defaultConfig } from '../../../library/model/defaults.js';
import { ON_APPROVE } from '../../../library/model/types.js';
import {
  changedRoutes,
  changedSetup,
  limitStatuses,
  mayEditOrganizationLimit,
  numberOf,
  ON_APPROVE_CHOICES,
  REVIEW_CHOICES,
  RUN_LIMITS,
  routeOf,
  takenCheckName,
  withCheck,
  withPerson,
  withSetup,
} from '../../../web/views/settings/facts.js';

const checks = [
  { name: 'test', run: 'npm test', timeout_s: 600 },
  { name: 'lint', run: 'npm run lint', timeout_s: 120 },
];

describe('the settings page', () => {
  it('allows hosted limits only after signed-in human admin identity and active scope are confirmed', () => {
    const active = { signedIn: true, archived: false };
    expect(mayEditOrganizationLimit(true, 'owner', active)).toBe(true);
    for (const who of [undefined, '', 'agent:claude'])
      expect(mayEditOrganizationLimit(true, who, active)).toBe(false);
    expect(mayEditOrganizationLimit(false, 'member', active)).toBe(false);
    for (const account of [
      undefined,
      { signedIn: true },
      { signedIn: false, archived: false },
      { ...active, archived: true },
      { ...active, canChange: false as const },
    ])
      expect(mayEditOrganizationLimit(true, 'owner', account)).toBe(false);
  });
  it('offers every review mode the board knows, once each', () => {
    expect(REVIEW_CHOICES.map((choice) => choice.mode)).toEqual(['human', 'agent', 'gates']);
  });

  it('offers a limit for the working statuses, and for any other one set by hand', () => {
    expect(limitStatuses({})).toEqual(['todo', 'in_progress', 'blocked', 'in_review']);
    expect(limitStatuses({ done: 3, in_progress: 2 })).toEqual([
      'todo',
      'in_progress',
      'blocked',
      'in_review',
      'done',
    ]);
  });

  it('reads an empty field as no value and anything else as the board will judge it', () => {
    expect(numberOf('')).toBeUndefined();
    expect(numberOf('   ')).toBeUndefined();
    expect(numberOf(' 3 ')).toBe(3);
    expect(numberOf('1.5')).toBe(1.5);
    expect(numberOf('three')).toBeNaN();
  });

  it('adds a person once', () => {
    expect(withPerson(['ada'], 'bharat')).toEqual(['ada', 'bharat']);
    expect(withPerson(['ada', 'bharat'], 'bharat')).toBeUndefined();
  });

  it('changes one check by its name and keeps the others and their order', () => {
    expect(withCheck(checks, 'lint', { timeout_s: 60 })).toEqual([
      checks[0],
      { name: 'lint', run: 'npm run lint', timeout_s: 60 },
    ]);
    expect(withCheck(checks, 'gone', { run: 'true' })).toBeUndefined();
    expect(checks[1]?.timeout_s).toBe(120);
  });

  it('says a check name is taken only when it is', () => {
    expect(takenCheckName(checks, '')).toBeUndefined();
    expect(takenCheckName(checks, 'build')).toBeUndefined();
    expect(takenCheckName(checks, ' test ')).toBe('There is a check called test already.');
  });
});

describe('the agent run settings', () => {
  /** Whether the board takes the conductor with one setting changed. */
  const takes = (key: string, value: number) => {
    const config = defaultConfig('GEN', 'Genesis', []);
    const text = serializeConfig({ ...config, conductor: { ...config.conductor, [key]: value } });
    try {
      parseConfig(text);
      return true;
    } catch {
      return false;
    }
  };

  it('offers every way to land approved work, once each', () => {
    expect(ON_APPROVE_CHOICES.map((choice) => choice.how)).toEqual([...ON_APPROVE]);
  });

  it('bounds each limit where the board does', () => {
    for (const limit of RUN_LIMITS) {
      expect(takes(limit.key, limit.min), `${limit.key} at its least`).toBe(true);
      // The page asks a run for a minute at least; the board takes any time above none.
      const below = limit.min === 0 ? -1 : limit.step === 'any' ? limit.min / 2 : limit.min - 1;
      if (limit.key !== 'max_minutes') expect(takes(limit.key, below), limit.key).toBe(false);
      if (limit.max !== undefined) {
        expect(takes(limit.key, limit.max), `${limit.key} at its most`).toBe(true);
        expect(takes(limit.key, limit.max + 1), `${limit.key} past its most`).toBe(false);
      }
      if (limit.step !== 'any') expect(takes(limit.key, limit.min + 0.5), limit.key).toBe(false);
    }
  });

  it('adds a setup command once, trimmed', () => {
    expect(withSetup(['npm ci'], ' cargo fetch --locked ')).toEqual([
      'npm ci',
      'cargo fetch --locked',
    ]);
    expect(withSetup(['npm ci'], 'npm ci ')).toBe('npm ci is on the list already.');
  });

  it('changes or removes a setup command by what it said, and keeps the order', () => {
    const setup = ['npm ci', 'npm run build'];
    expect(changedSetup(setup, 'npm ci', ' pnpm install ')).toEqual([
      'pnpm install',
      'npm run build',
    ]);
    expect(changedSetup(setup, 'npm ci', undefined)).toEqual(['npm run build']);
    expect(changedSetup(setup, 'npm run build', '  ')).toEqual(['npm ci']);
    expect(changedSetup(setup, 'make', 'make all')).toBeUndefined();
    expect(setup).toEqual(['npm ci', 'npm run build']);
  });
});

describe('the routing settings', () => {
  const docs = { when: 'label:docs', agent: 'codex' };
  const urgent = { when: 'priority:urgent', agent: 'claude', model: 'opus' };
  const rest = { agent: 'claude' };

  it('writes a rule as typed, with no query for every ticket and no agent: prefix', () => {
    expect(routeOf(' label:docs ', ' agent:codex ', '')).toEqual(docs);
    expect(routeOf('', 'claude', ' opus ')).toEqual({ agent: 'claude', model: 'opus' });
    expect(routeOf('   ', 'claude', '')).toEqual(rest);
  });

  it('moves a rule one place up and removes one, found by what it says', () => {
    const routes = [docs, urgent, rest];
    expect(changedRoutes(routes, { ...urgent }, 'up')).toEqual([urgent, docs, rest]);
    expect(changedRoutes(routes, { agent: 'claude' }, 'remove')).toEqual([docs, urgent]);
    expect(routes).toEqual([docs, urgent, rest]);
  });

  it('does nothing to a rule that is first already, or has changed since', () => {
    expect(changedRoutes([docs, rest], docs, 'up')).toBeUndefined();
    expect(changedRoutes([docs, rest], { ...urgent, model: 'sonnet' }, 'remove')).toBeUndefined();
    expect(
      changedRoutes([docs, rest], { when: 'label:docs', agent: 'claude' }, 'up'),
    ).toBeUndefined();
  });
});
