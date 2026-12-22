/** A project's home (D-164): what it works out of the board, without a page. */
import { describe, expect, it } from 'vitest';
import {
  briefLine,
  daysText,
  epicsOf,
  firstSteps,
  flowOf,
  mostLinked,
  upNext,
  weekOf,
} from '../../../web/views/home/facts.js';
import { card } from './fakes.js';

const NOW = Date.parse('2026-11-26T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

describe('flowOf', () => {
  it('counts the tickets at each step and leaves epics out', () => {
    const counts = flowOf([
      card('CLA-1', { type: 'epic', status: 'in_progress' }),
      card('CLA-2', { status: 'done' }),
      card('CLA-3', { status: 'done' }),
      card('CLA-4', { status: 'blocked' }),
      card('CLA-5', { status: 'backlog' }),
    ]);
    expect(counts).toEqual({
      backlog: 1,
      todo: 0,
      in_progress: 0,
      blocked: 1,
      in_review: 0,
      done: 2,
    });
  });
});

describe('epicsOf', () => {
  it('tallies each epic’s tickets, open epics first and finished ones last', () => {
    const epics = epicsOf([
      card('CLA-1', { type: 'epic', title: 'Sign in' }),
      card('CLA-2', { type: 'epic', title: 'Billing' }),
      card('CLA-3', { type: 'epic', title: 'Search' }),
      card('CLA-4', { epic: 'CLA-1', status: 'done' }),
      card('CLA-5', { epic: 'CLA-2', status: 'done' }),
      card('CLA-6', { epic: 'CLA-2', status: 'todo' }),
      card('CLA-7', { epic: 'CLA-9', status: 'done' }),
      card('CLA-8'),
    ]);
    expect(epics).toEqual([
      { id: 'CLA-2', title: 'Billing', done: 1, total: 2 },
      { id: 'CLA-3', title: 'Search', done: 0, total: 0 },
      { id: 'CLA-1', title: 'Sign in', done: 1, total: 1 },
    ]);
  });

  it('gives nothing for a board with no epics', () => {
    expect(epicsOf([card('CLA-1')])).toEqual([]);
  });
});

describe('upNext', () => {
  it('gives the tickets to do in board order, no epics, no more than asked', () => {
    const next = upNext(
      [
        card('CLA-1', { type: 'epic' }),
        card('CLA-2'),
        card('CLA-3', { status: 'in_progress' }),
        card('CLA-4'),
        card('CLA-5'),
      ],
      2,
    );
    expect(next.map((each) => each.id)).toEqual(['CLA-2', 'CLA-4']);
  });
});

describe('weekOf', () => {
  it('sets this week’s finished work against the week before, and how long work took', () => {
    const week = weekOf(
      [
        card('CLA-1', { status: 'done', started: daysAgo(4), completed: daysAgo(1) }),
        card('CLA-2', { status: 'done', started: daysAgo(3), completed: daysAgo(2) }),
        card('CLA-3', { status: 'done', started: daysAgo(15), completed: daysAgo(10) }),
        card('CLA-4', { status: 'done', completed: daysAgo(40) }),
        card('CLA-5', { status: 'in_progress', started: daysAgo(1) }),
        card('CLA-6', { type: 'epic', status: 'in_progress' }),
      ],
      NOW,
    );
    // Three days, one day and five days: the middle is three.
    expect(week).toEqual({ done: 2, before: 1, working: 1, cycleDays: 3 });
  });

  it('takes the mean of the two middle times when there is an even number of them', () => {
    const week = weekOf(
      [
        card('CLA-1', { status: 'done', started: daysAgo(3), completed: daysAgo(1) }),
        card('CLA-2', { status: 'done', started: daysAgo(5), completed: daysAgo(1) }),
      ],
      NOW,
    );
    expect(week.cycleDays).toBe(3);
  });

  it('leaves the time out when nothing finished lately, and ignores dates it cannot read', () => {
    const week = weekOf(
      [
        card('CLA-1', { status: 'done', completed: 'not a date' }),
        card('CLA-2', { status: 'done', completed: daysAgo(-2) }),
        card('CLA-3', { status: 'done', started: daysAgo(1), completed: daysAgo(2) }),
        card('CLA-4', { status: 'todo', completed: daysAgo(1) }),
      ],
      NOW,
    );
    expect(week).toEqual({ done: 1, before: 0, working: 0 });
  });
});

describe('daysText', () => {
  it('reads under a day as hours and longer to one place', () => {
    expect(daysText(0.01)).toBe('1 hour');
    expect(daysText(0.5)).toBe('12 hours');
    expect(daysText(1)).toBe('1 day');
    expect(daysText(2.345)).toBe('2.3 days');
  });
});

describe('briefLine', () => {
  it('gives the first line that says something, without its Markdown marks', () => {
    const text = [
      '---',
      'title: Idea',
      '---',
      '# Payments',
      '<!-- written by the team -->',
      '',
      '> A **checkout** for [small shops](https://example.com) that links [[people/ada|Ada]].',
      'More text.',
    ].join('\n');
    expect(briefLine(text)).toBe('A checkout for small shops that links Ada.');
  });

  it('gives nothing for a brief with only headings, and shortens a long line', () => {
    expect(briefLine('# Title\n\n## Part\n')).toBeUndefined();
    expect(briefLine('')).toBeUndefined();
    const long = briefLine('word '.repeat(100), 20);
    expect(long).toHaveLength(20);
    expect(long?.endsWith('…')).toBe(true);
  });
});

describe('mostLinked', () => {
  it('counts links both ways, leaves out notes not written, and gives the hubs first', () => {
    const notes = [
      { path: 'a.md', title: 'A', kind: 'note', links: ['b.md', 'c.md', 'a.md'] },
      { path: 'b.md', title: 'B', kind: 'note', links: ['c.md', 'c.md'] },
      { path: 'c.md', title: 'C', kind: 'note', links: [] },
      { path: 'tags/x.md', title: 'x', kind: 'tag', links: ['c.md'], virtual: true as const },
      { path: 'd.md', title: 'D', kind: 'note', links: [] },
    ];
    expect(mostLinked(notes).map((note) => [note.path, note.count])).toEqual([
      ['c.md', 3],
      ['a.md', 2],
      ['b.md', 2],
    ]);
    expect(mostLinked(notes, 1)).toHaveLength(1);
  });
});

describe('firstSteps', () => {
  const none = { brief: false, plans: 0, cards: [], chats: [], offersTicketChat: true };
  const ticked = (facts: Parameters<typeof firstSteps>[0]) =>
    firstSteps(facts)
      .steps.filter((step) => step.done)
      .map((step) => step.key);

  it('shows every step to do on an empty board', () => {
    expect(firstSteps(none)).toEqual({
      steps: ['brief', 'plan', 'ticket', 'chat', 'review'].map((key) => ({ key, done: false })),
      show: true,
    });
  });

  it('ticks each step from the board, however it was done', () => {
    expect(ticked({ ...none, brief: true })).toEqual(['brief']);
    expect(ticked({ ...none, plans: 1 })).toEqual(['plan']);
    expect(ticked({ ...none, cards: [card('CLA-1', { type: 'epic' })] })).toEqual(['plan']);
    expect(ticked({ ...none, cards: [card('CLA-1', { status: 'todo' })] })).toEqual(['ticket']);
    expect(ticked({ ...none, chats: [{ role: 'ticket', ticket: 'CLA-1' }] })).toEqual(['chat']);
    expect(ticked({ ...none, chats: [{ role: 'board' }], hasTicketChat: true })).toEqual(['chat']);
    expect(ticked({ ...none, chats: [{ role: 'ticket', ticket: ' ' }] })).toEqual([]);
    expect(ticked({ ...none, hasTicketChat: false })).toEqual([]);
    expect(ticked({ ...none, offersTicketChat: false, hasTicketChat: true })).toEqual([]);
    expect(ticked({ ...none, chats: [{ role: 'board' }, { role: 'ticket' }] })).toEqual([]);
    expect(ticked({ ...none, cards: [card('CLA-1', { status: 'in_review' })] })).toEqual([
      'ticket',
    ]);
    for (const status of ['blocked', 'in_progress'] as const)
      expect(ticked({ ...none, cards: [card('CLA-1', { status })] })).toEqual(['ticket']);
    expect(firstSteps({ ...none, offersTicketChat: false }).steps.map((s) => s.key)).toEqual([
      'brief',
      'plan',
      'ticket',
      'review',
    ]);
  });

  it('goes once a ticket is done, or every step is', () => {
    expect(firstSteps({ ...none, cards: [card('CLA-1', { status: 'done' })] }).show).toBe(false);
    const all = {
      brief: true,
      plans: 1,
      cards: [card('CLA-1', { status: 'in_review' })],
      chats: [{ role: 'ticket' as const, ticket: 'CLA-1', state: 'ended' }],
      offersTicketChat: true,
    };
    expect(firstSteps(all).show).toBe(true);
    expect(ticked(all)).toEqual(['brief', 'plan', 'ticket', 'chat']);
  });
});
