/** Where the page is, in the address after `#`. */
import { describe, expect, it } from 'vitest';
import {
  createRouter,
  formatRoute,
  parseRoute,
  setProjectRoutePrefix,
} from '../../../web/state/router.js';

describe('parseRoute and formatRoute', () => {
  it('reads every view and its settings', () => {
    expect(parseRoute('#/board?q=status%3Atodo&group=assignee')).toEqual({
      view: 'board',
      params: { q: 'status:todo', group: 'assignee' },
    });
    expect(parseRoute('#/backlog')).toEqual({ view: 'backlog', params: {} });
    expect(parseRoute('#/sprint/s3')).toEqual({ view: 'sprint', sprint: 'S3', params: {} });
    expect(parseRoute('#/activity?actor=agent%3Aclaude')).toEqual({
      view: 'activity',
      params: { actor: 'agent:claude' },
    });
  });

  it('falls back to the board for anything it does not know', () => {
    expect(parseRoute('')).toEqual({ view: 'board', params: {} });
    expect(parseRoute('#/nowhere/at/all')).toEqual({ view: 'board', params: {} });
    expect(parseRoute('#/sprint/../../etc')).toEqual({ view: 'sprint', params: {} });
    expect(parseRoute('#/ticket/not a ticket')).toEqual({ view: 'board', params: {} });
  });

  it('opens an old link to the runs at Agents, on its runs (D-164)', () => {
    expect(parseRoute('#/runs')).toEqual({ view: 'agents', params: { show: 'runs' } });
    expect(parseRoute('#/runs?run=r-1')).toEqual({
      view: 'agents',
      params: { show: 'runs', run: 'r-1' },
    });
    expect(parseRoute('#/agents')).toEqual({ view: 'agents', params: {} });
    expect(parseRoute('#/project')).toEqual({ view: 'project', params: {} });
    expect(parseRoute('#/plan?plan=p-1')).toEqual({ view: 'plan', params: { plan: 'p-1' } });
  });

  it('reads an address with a broken escape rather than stopping the page', () => {
    // Regression: `%` not followed by two hex digits threw, and the page never drew.
    expect(parseRoute('#/ticket/%E0%A4%A')).toEqual({ view: 'board', params: {} });
    expect(parseRoute('#/backlog%')).toEqual({ view: 'board', params: {} });
    expect(parseRoute('#/sprint/%zz?q=a%zz')).toEqual({ view: 'sprint', params: { q: 'a%zz' } });
    expect(parseRoute('#/%62acklog')).toEqual({ view: 'backlog', params: {} });
  });

  it('opens a ticket over the view behind it, or the board', () => {
    expect(parseRoute('#/ticket/cla-12')).toEqual({ view: 'board', params: {}, ticket: 'CLA-12' });
    expect(parseRoute('#/ticket/CLA-12', { view: 'backlog', params: { q: 'x' } })).toEqual({
      view: 'backlog',
      params: { q: 'x' },
      ticket: 'CLA-12',
    });
  });

  it('writes what it reads', () => {
    for (const hash of [
      '#/board',
      '#/board?q=status:todo',
      '#/sprint/S3',
      '#/ticket/CLA-12',
      '#/needs',
      '#/docs?doc=page/conventions',
      '#/graph?epic=CLA-4&sprint=S3',
      '#/activity?at=2026-11-12T15:04:09Z',
    ]) {
      expect(formatRoute(parseRoute(hash))).toBe(hash);
    }
    expect(formatRoute({ view: 'board', params: { q: '' } })).toBe('#/board');
    expect(parseRoute('#/docs?doc=page%2Fconventions').params.doc).toBe('page/conventions');
    // Written by hand or by an older page, the encoded colon reads the same.
    expect(parseRoute('#/board?q=status%3Atodo').params.q).toBe('status:todo');
    expect(formatRoute({ view: 'board', params: { q: 'path:src/a&b' } })).toBe(
      '#/board?q=path:src/a%26b',
    );
  });
});

function fakePlace(start: string) {
  const place = {
    hash: start,
    history: [start] as string[],
    listeners: [] as (() => void)[],
    assign(hash: string) {
      place.hash = hash;
      place.history.push(hash);
      for (const on of place.listeners) on();
    },
    replace(hash: string) {
      place.hash = hash;
      place.history[place.history.length - 1] = hash;
    },
  };
  return place;
}

describe('createRouter', () => {
  it('opens a ticket over the current view and closes back to it', () => {
    const place = fakePlace('#/backlog?q=bug');
    const router = createRouter(place, (on) => {
      place.listeners.push(on);
      return () => {};
    });
    router.openTicket('CLA-3');
    expect(place.hash).toBe('#/ticket/CLA-3');
    expect(router.route.value).toEqual({ view: 'backlog', params: { q: 'bug' }, ticket: 'CLA-3' });
    router.closeTicket();
    expect(place.hash).toBe('#/backlog?q=bug');
    expect(router.route.value.ticket).toBeUndefined();
  });

  it('changes a view’s settings without a new history entry', () => {
    const place = fakePlace('#/board');
    const router = createRouter(place, (on) => {
      place.listeners.push(on);
      return () => {};
    });
    router.setParams({ q: 'priority:p0' });
    expect(place.history).toEqual(['#/board?q=priority:p0']);
    expect(router.route.value.params).toEqual({ q: 'priority:p0' });
    router.setParams({ q: '' });
    expect(router.route.value.params).toEqual({});
  });

  it('keeps a ticket open while the view behind it changes its settings', () => {
    const place = fakePlace('#/board');
    const router = createRouter(place, (on) => {
      place.listeners.push(on);
      return () => {};
    });
    router.openTicket('CLA-1');
    router.setParams({ group: 'epic' });
    expect(place.hash).toBe('#/ticket/CLA-1');
    expect(router.route.value).toEqual({
      view: 'board',
      params: { group: 'epic' },
      ticket: 'CLA-1',
    });
    router.closeTicket();
    expect(place.hash).toBe('#/board?group=epic');
  });

  it('goes to views, and a ticket loaded alone closes to the board', () => {
    const place = fakePlace('#/ticket/CLA-9');
    let stopped = false;
    const router = createRouter(place, (on) => {
      place.listeners.push(on);
      return () => {
        stopped = true;
      };
    });
    expect(router.route.value.ticket).toBe('CLA-9');
    router.closeTicket();
    expect(place.hash).toBe('#/board');
    router.go({ view: 'sprint', sprint: 'S2', params: {} });
    expect(router.route.value).toEqual({ view: 'sprint', sprint: 'S2', params: {} });
    router.stop();
    expect(stopped).toBe(true);
  });
});

describe('organization project canonical routes', () => {
  it('preserves the explicit workspace and project scope for native views, filters and ticket panels', () => {
    const prefix = '#/workspaces/workspace-id/projects/project-id';
    setProjectRoutePrefix(prefix);
    try {
      expect(parseRoute(prefix + '/time?view=team')).toEqual({
        view: 'time',
        params: { view: 'team' },
      });
      expect(formatRoute({ view: 'members', params: {} })).toBe(prefix + '/members');
      expect(formatRoute({ view: 'board', params: {}, ticket: 'AI-12' })).toBe(
        prefix + '/tickets/AI-12',
      );
      expect(parseRoute(prefix + '/tickets/AI-12')).toEqual({
        view: 'board',
        params: {},
        ticket: 'AI-12',
      });
      expect(formatRoute({ view: 'time', params: { month: '2026-10' } })).toBe(
        prefix + '/time?month=2026-10',
      );
    } finally {
      setProjectRoutePrefix('');
    }
    expect(formatRoute({ view: 'board', params: {}, ticket: 'AI-12' })).toBe('#/ticket/AI-12');
  });
});
