/**
 * The page's store against a client that answers as the server does: the board arriving whole
 * then as patches, changes shown at once and taken back on a refusal, and the live region.
 */
import { describe, expect, it } from 'vitest';
import type { Event } from '../../../library/model/types.js';
import {
  type Account,
  type Answer,
  type BoardValue,
  CallError,
  type Card,
  type ClaraClient,
  type Follower,
  type Patch,
} from '../../../web/client/types.js';
import { type Clara, canChange } from '../../../web/state/context.js';
import { createStore } from '../../../web/state/store.js';

function card(id: string, rank: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    title: `Ticket ${id}`,
    type: 'task',
    status: 'todo',
    priority: 'p2',
    labels: [],
    depends_on: [],
    links: {},
    rank,
    created: '2026-11-17T10:00:00.000Z',
    updated: '2026-11-17T10:00:00.000Z',
    criteria: { done: 0, total: 0 },
    waiting_for: [],
    ...extra,
  } as Card;
}

function board(version: string, tickets: Card[]): BoardValue {
  return {
    version,
    tickets,
    config: {} as BoardValue['config'],
    sprints: [],
    releases: [],
    agents: [],
    views: [],
    problems: [],
  };
}

let eventCount = 0;
function event(
  kind: string,
  actor: string,
  ticket: string,
  data: Record<string, unknown> = {},
): Event {
  eventCount++;
  return {
    v: 1,
    id: `01JCLARA${String(eventCount).padStart(18, '0')}`,
    ts: '2026-11-17T12:00:00.000Z',
    actor,
    kind,
    ticket,
    data,
  };
}

function patch(from: string, to: string, tickets: Card[], events: Event[] = []): Patch {
  return { from, to, tickets, removed: [], events };
}

/** Timers run by hand, in the order they are due. */
function clock() {
  let now = 0;
  let queue: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number) => {
      const handle = { at: now + ms, run };
      queue.push(handle);
      return handle;
    },
    clearTimeout: (handle: unknown) => {
      queue = queue.filter((item) => item !== handle);
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const due = queue[0];
        if (due === undefined || due.at > until) break;
        queue.shift();
        now = due.at;
        due.run();
      }
      now = until;
    },
  };
}

type Handler = (input: Record<string, unknown>) => Answer<unknown> | Promise<Answer<unknown>>;

function fakeClient(handlers: Record<string, Handler> = {}) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  let follower: Follower | undefined;
  let reconnects = 0;
  let closed = false;
  const client: ClaraClient = {
    session: async () => ({ actor: 'ada', version: '0.1.0' }),
    async call<T>(name: string, input: Record<string, unknown> = {}) {
      calls.push({ name, input });
      const handler = handlers[name];
      if (handler === undefined) {
        if (name === 'activity.list')
          return {
            value: { events: [] },
            version: 'v1',
            changed: false,
            warnings: [],
          } as unknown as Answer<T>;
        if (name === 'activity.inbox')
          return {
            value: { blocked: [], review: [], mentions: [] },
            version: 'v1',
            changed: false,
            warnings: [],
          } as unknown as Answer<T>;
        throw new Error(`no handler for ${name}`);
      }
      return (await handler(input)) as Answer<T>;
    },
    follow(next) {
      follower = next;
      next.connection('connecting');
      return {
        reconnect: () => {
          reconnects++;
        },
        close: () => {
          closed = true;
        },
      };
    },
  };
  return {
    client,
    calls,
    follower: () => follower as Follower,
    reconnects: () => reconnects,
    closed: () => closed,
  };
}

/** An answer; a change names its first event after the version it made, as `E-<version>`. */
const answer = <T>(
  value: T,
  version: string,
  changed = true,
  warnings: string[] = [],
  events: string[] = changed ? [`E-${version}`] : [],
): Answer<T> => ({ value, version, changed, events, warnings });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createStore', () => {
  it('takes the board whole, then patches, and asks for a whole board when one was missed', async () => {
    const fake = fakeClient();
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    expect(store.connection.value).toBe('connecting');
    fake.follower().connection('live');
    fake.follower().board(board('v1', [card('CLA-1', 'a'), card('CLA-2', 'b')]));
    await flush();
    expect(store.me.value).toBe('ada');
    expect(store.cards.value.map((c) => c.id)).toEqual(['CLA-1', 'CLA-2']);
    expect(store.byId.value.get('CLA-2')?.rank).toBe('b');
    fake.follower().patch(patch('v1', 'v2', [card('CLA-2', '0', { status: 'done' })]));
    expect(store.cards.value.map((c) => c.id)).toEqual(['CLA-2', 'CLA-1']);
    expect(store.board.value?.version).toBe('v2');
    expect(store.byId.value.get('CLA-2')?.status).toBe('done');
    fake.follower().patch(patch('v9', 'v10', []));
    expect(fake.reconnects()).toBe(1);
    expect(store.board.value?.version).toBe('v2');
    fake.follower().problem({ code: 'BROKEN', message: 'm', hint: 'h' });
    expect(store.problem.value?.code).toBe('BROKEN');
    store.stop();
    expect(fake.closed()).toBe(true);
  });

  it('seeds the feed once, newest first, and adds each patch’s events on top', async () => {
    const old = event('created', 'ada', 'CLA-1');
    const fake = fakeClient({ 'activity.list': () => answer({ events: [old] }, 'v1', false) });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    await flush();
    const a = event('claimed', 'agent:claude', 'CLA-1');
    const b = event('checkpointed', 'agent:claude', 'CLA-1');
    fake.follower().patch(patch('v1', 'v2', [], [a, b]));
    expect(store.events.value.map((e) => e.kind)).toEqual(['checkpointed', 'claimed', 'created']);
    expect(store.agentLines.value.get('CLA-1')?.kind).toBe('checkpointed');
    fake.follower().board(board('v2', [card('CLA-1', 'a')]));
    await flush();
    expect(fake.calls.filter((c) => c.name === 'activity.list')).toHaveLength(1);
  });

  it('puts an event pulled from another machine in its place, not on top, and each once', () => {
    const older = event('commented', 'bharat', 'CLA-1');
    const newer = event('claimed', 'agent:claude', 'CLA-1');
    const fake = fakeClient();
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    fake.follower().patch(patch('v1', 'v2', [], [newer]));
    fake.follower().patch(patch('v2', 'v3', [], [older, newer]));
    expect(store.events.value.map((e) => e.kind)).toEqual(['claimed', 'commented']);
    expect(store.agentLines.value.get('CLA-1')?.kind).toBe('claimed');
  });

  it('shows a change at once and keeps it until the board has caught up', async () => {
    const fake = fakeClient({ 'ticket.move': () => answer({}, 'v2') });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    const done = store.act(
      'ticket.move',
      { id: 'CLA-1', to: 'in_progress' },
      { optimistic: [{ id: 'CLA-1', change: { status: 'in_progress' } }] },
    );
    expect(store.byId.value.get('CLA-1')?.status).toBe('in_progress');
    await done;
    // The answer came before the patch: the change stays on show.
    expect(store.byId.value.get('CLA-1')?.status).toBe('in_progress');
    fake.follower().patch(patch('v1', 'v2', [card('CLA-1', 'a', { status: 'in_progress' })]));
    expect(store.byId.value.get('CLA-1')?.status).toBe('in_progress');
    // The patch moved the card back, as another person's later change would.
    fake.follower().patch(patch('v2', 'v3', [card('CLA-1', 'a', { status: 'todo' })]));
    expect(store.byId.value.get('CLA-1')?.status).toBe('todo');
  });

  it('makes a second change to a setting on top of the first while the board catches up', async () => {
    let version = 1;
    const fake = fakeClient({
      'config.set': (input) => {
        version += 1;
        return answer({ config: { conductor: { setup: input.value } } }, `v${version}`);
      },
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
    });
    store.start();
    const settings = (setup: string[]) =>
      ({ conductor: { setup } }) as unknown as BoardValue['config'];
    fake.follower().board({ ...board('v1', []), config: settings([]) });
    await store.act('config.set', { key: 'conductor.setup', value: ['npm ci'] });
    // The board has not shown v2 yet: a change made now is made to what was saved.
    expect(store.config.value?.conductor.setup).toEqual(['npm ci']);
    await store.act('config.set', { key: 'conductor.setup', value: ['npm ci', 'npm run build'] });
    fake.follower().board({ ...board('v2', []), config: settings(['npm ci']) });
    expect(store.config.value?.conductor.setup).toEqual(['npm ci', 'npm run build']);
    fake.follower().board({ ...board('v3', []), config: settings(['npm ci', 'npm run build']) });
    expect(store.config.value).toBe(store.board.value?.config);
    // Later changes by anyone show as the board has them.
    fake.follower().board({ ...board('v4', []), config: settings([]) });
    expect(store.config.value?.conductor.setup).toEqual([]);
  });

  it('keeps saved settings until a fresh board shows the latest state', async () => {
    const fake = fakeClient({
      'config.set': (input) => answer({ config: { conductor: { setup: input.value } } }, 'v9'),
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      settleMs: 1000,
    });
    store.start();
    fake.follower().board(board('v1', []));
    await store.act('config.set', { key: 'conductor.setup', value: ['npm ci'] });
    expect(store.config.value?.conductor.setup).toEqual(['npm ci']);
    time.advance(1000);
    expect(store.config.value?.conductor.setup).toEqual(['npm ci']);
    expect(fake.reconnects()).toBe(1);
    fake.follower().board({
      ...board('v10', []),
      config: { conductor: { setup: ['npm test'] } } as unknown as BoardValue['config'],
    });
    expect(store.config.value?.conductor.setup).toEqual(['npm test']);
    expect(store.config.value).toBe(store.board.value?.config);
  });

  it('lifts a change at once when the patch came before the answer', async () => {
    let release: () => void = () => {};
    const fake = fakeClient({
      'ticket.move': () => new Promise((resolve) => (release = () => resolve(answer({}, 'v2')))),
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    const done = store.act(
      'ticket.move',
      { id: 'CLA-1', to: 'done' },
      { optimistic: [{ id: 'CLA-1', change: { status: 'done' } }] },
    );
    fake.follower().patch(patch('v1', 'v2', [card('CLA-1', 'a', { status: 'done' })]));
    release();
    await done;
    fake.follower().patch(patch('v2', 'v3', [card('CLA-1', 'a', { status: 'todo' })]));
    expect(store.byId.value.get('CLA-1')?.status).toBe('todo');
  });

  it('waits for a causally fresh full board instead of dropping an acknowledged move on a timer', async () => {
    const fake = fakeClient({ 'ticket.move': () => answer({}, 'v2') });
    const time = clock();
    const store = createStore(fake.client, { ...time, settleMs: 3000 });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a', { status: 'in_progress' })]));
    await store.act(
      'ticket.move',
      { id: 'CLA-1', to: 'in_review' },
      {
        optimistic: [{ id: 'CLA-1', change: { status: 'in_review' } }],
      },
    );
    time.advance(2999);
    expect(fake.reconnects()).toBe(0);
    time.advance(15001);
    expect(store.byId.value.get('CLA-1')?.status).toBe('in_review');
    expect(fake.reconnects()).toBe(1);
    // A fresh, post-ack snapshot may legitimately include somebody else's move.
    fake.follower().board(board('later-opaque-rev', [card('CLA-1', 'a', { status: 'done' })]));
    expect(store.byId.value.get('CLA-1')?.status).toBe('done');
    expect(fake.calls.filter(({ name }) => name === 'ticket.move')).toHaveLength(1);
    store.stop();
  });

  it('keeps an acknowledged status when a second update of the same card is refused before the board catches up', async () => {
    const fake = fakeClient({
      'ticket.move': () => answer({}, 'v2'),
      'ticket.update': () => {
        throw new CallError('INVALID_INPUT', 'Update refused.', 'Try again.', 400);
      },
    });
    const time = clock();
    const store = createStore(fake.client, time);
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    await store.act(
      'ticket.move',
      { id: 'CLA-1', to: 'in_review' },
      { optimistic: [{ id: 'CLA-1', change: { status: 'in_review' } }] },
    );
    const result = await store.act(
      'ticket.update',
      { id: 'CLA-1', priority: 'p0' },
      { optimistic: [{ id: 'CLA-1', change: { priority: 'p0' } }] },
    );
    expect(result).toBeInstanceOf(CallError);
    expect(store.byId.value.get('CLA-1')).toMatchObject({ status: 'in_review', priority: 'p2' });
    store.stop();
  });

  it.each(['refuse', 'commit'] as const)(
    'never resurrects an earlier overlapping field when the newer write is reflected first (%s)',
    async (outcome) => {
      let resolveOld!: (a: Answer<unknown>) => void;
      let refuseOld!: (e: Error) => void;
      const fake = fakeClient({
        first: () =>
          new Promise((resolve, reject) => {
            resolveOld = resolve;
            refuseOld = reject;
          }),
        second: () => answer({}, 'opaque-B'),
      });
      const time = clock(),
        store = createStore(fake.client, time);
      store.start();
      const other = card('CLA-2', 'b');
      fake.follower().board(board('v1', [card('CLA-1', 'a'), other]));
      const first = store.act(
        'first',
        {},
        {
          optimistic: [
            { id: 'CLA-1', change: { status: 'in_progress', priority: 'p0' } },
            { id: 'CLA-2', change: { priority: 'p1' } },
          ],
        },
      );
      await store.act(
        'second',
        {},
        { optimistic: [{ id: 'CLA-1', change: { status: 'in_review' } }] },
      );
      fake.follower().patch(patch('v1', 'opaque-B', [card('CLA-1', 'a', { status: 'in_review' })]));
      // The second write won the shared field; the older pending fields still have their own life.
      expect(store.byId.value.get('CLA-1')).toMatchObject({ status: 'in_review', priority: 'p0' });
      expect(store.byId.value.get('CLA-2')?.priority).toBe('p1');
      if (outcome === 'refuse') {
        refuseOld(new CallError('INVALID_INPUT', 'Refused.', 'Check again.', 400));
        await first;
        expect(store.byId.value.get('CLA-1')).toMatchObject({
          status: 'in_review',
          priority: 'p2',
        });
        expect(store.byId.value.get('CLA-2')?.priority).toBe('p2');
      } else {
        resolveOld(answer({}, 'actually-later'));
        await first;
        expect(store.byId.value.get('CLA-1')?.status).toBe('in_review');
        fake
          .follower()
          .patch(
            patch('opaque-B', 'actually-later', [
              card('CLA-1', 'a', { status: 'in_progress', priority: 'p0' }),
              card('CLA-2', 'b', { priority: 'p1' }),
            ]),
          );
        expect(store.byId.value.get('CLA-1')).toMatchObject({
          status: 'in_progress',
          priority: 'p0',
        });
      }
      store.stop();
    },
  );

  it('coalesces confirmed writes, keeps acknowledgements after a refresh began, and never resends mutations', async () => {
    const fake = fakeClient({
      first: () => answer({}, 'A'),
      second: () => answer({}, 'B'),
      third: () => answer({}, 'C'),
    });
    const time = clock(),
      store = createStore(fake.client, { ...time, settleMs: 100 });
    store.start();
    const one = card('CLA-1', 'a'),
      two = card('CLA-2', 'b');
    fake.follower().board(board('base', [one, two]));
    await store.act('first', {}, { optimistic: [{ id: one.id, change: { status: 'in_review' } }] });
    await store.act('second', {}, { optimistic: [{ id: two.id, change: { priority: 'p0' } }] });
    time.advance(100);
    expect(fake.reconnects()).toBe(1);
    await store.act('third', {}, { optimistic: [{ id: two.id, change: { status: 'blocked' } }] });
    time.advance(16000);
    expect(fake.reconnects()).toBe(1);
    fake.follower().connection('offline');
    expect(store.byId.value.get(one.id)?.status).toBe('in_review');
    fake.follower().board(board('later', [{ ...one, status: 'done' }, two]));
    expect(store.byId.value.get(one.id)?.status).toBe('done');
    expect(store.byId.value.get(two.id)).toMatchObject({ priority: 'p2', status: 'blocked' });
    time.advance(100);
    expect(fake.reconnects()).toBe(2);
    fake.follower().board(board('C', [one, { ...two, status: 'blocked' }]));
    expect(
      fake.calls.filter((c) => ['first', 'second', 'third'].includes(c.name)).map((c) => c.name),
    ).toEqual(['first', 'second', 'third']);
    store.stop();
  });

  it.each(['stop', 'locked'] as const)(
    'ignores late acknowledgements, queued boards and remaining write steps after %s',
    async (ending) => {
      let reply!: (answer: Answer<unknown>) => void;
      const fake = fakeClient({
        first: () => answer({}, 'A'),
        pending: () =>
          new Promise((r) => {
            reply = r;
          }),
        never: () => answer({}, 'never'),
      });
      const time = clock(),
        store = createStore(fake.client, { ...time, settleMs: 100 });
      store.start();
      const c = card('CLA-1', 'a');
      fake.follower().board(board('base', [c]));
      await store.act('first', {}, { optimistic: [{ id: c.id, change: { status: 'in_review' } }] });
      const pending = store.actAll(
        [
          { name: 'pending', input: {} },
          { name: 'never', input: {} },
        ],
        { optimistic: [{ id: c.id, change: { priority: 'p0' } }], done: 'Not a valid success' },
      );
      if (ending === 'stop') store.stop();
      else fake.follower().connection('locked');
      fake.follower().board(board('old-callback', [{ ...c, status: 'done' }]));
      reply(answer({}, 'old-ack'));
      expect(await pending).toBeInstanceOf(CallError);
      expect(store.byId.value.get(c.id)).toMatchObject({ status: 'todo', priority: 'p2' });
      expect(store.toasts.value.map((t) => t.message)).not.toContain('Not a valid success');
      time.advance(16000);
      expect(fake.reconnects()).toBe(0);
      expect(fake.calls.filter((c) => c.name === 'never')).toHaveLength(0);
      store.stop();
    },
  );

  it('does not automatically replay an ambiguous failed write or claim it succeeded; later board truth wins', async () => {
    const fake = fakeClient({
      move: () => {
        throw new CallError('OFFLINE', 'No response', 'Check the board', 0);
      },
    });
    const time = clock(),
      store = createStore(fake.client, time);
    store.start();
    const c = card('CLA-1', 'a');
    fake.follower().board(board('base', [c]));
    expect(
      await store.act(
        'move',
        {},
        { optimistic: [{ id: c.id, change: { status: 'in_review' } }], done: 'Saved.' },
      ),
    ).toBeInstanceOf(CallError);
    expect(store.byId.value.get(c.id)?.status).toBe('todo');
    expect(store.toasts.value.map((t) => t.message)).not.toContain('Saved.');
    fake.follower().board(board('it-did-land', [{ ...c, status: 'in_review' }]));
    expect(store.byId.value.get(c.id)?.status).toBe('in_review');
    expect(fake.calls.filter((c) => c.name === 'move')).toHaveLength(1);
    store.stop();
  });

  it('takes a change back when the board says no, with Clara’s message and hint', async () => {
    const fake = fakeClient({
      'ticket.move': () => {
        throw new CallError('WIP_LIMIT', 'In progress is full.', 'Finish something first.', 409);
      },
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    // The server sends the board in rank order, as `board.get` does.
    fake.follower().board(board('v1', [card('CLA-2', 'a'), card('CLA-1', 'b')]));
    const result = store.act(
      'ticket.move',
      { id: 'CLA-1', to: 'in_progress' },
      {
        optimistic: [{ id: 'CLA-1', change: { status: 'in_progress', rank: '0' } }],
      },
    );
    // Shown at once, in its new place.
    expect(store.cards.value.map((c) => c.id)).toEqual(['CLA-1', 'CLA-2']);
    await result;
    expect(await result).toBeInstanceOf(CallError);
    expect(store.byId.value.get('CLA-1')?.status).toBe('todo');
    expect(store.cards.value.map((c) => c.id)).toEqual(['CLA-2', 'CLA-1']);
    expect(store.toasts.value).toMatchObject([
      { tone: 'error', message: 'In progress is full.', hint: 'Finish something first.' },
    ]);
    await store.act('ticket.move', { id: 'CLA-1', to: 'in_progress' }, { quiet: true });
    expect(store.toasts.value).toHaveLength(1);
  });

  it('turns anything else thrown into a refusal, and a missing key into a locked page', async () => {
    const fake = fakeClient({
      'ticket.move': () => {
        throw new Error('bug');
      },
      'ticket.claim': () => {
        throw new CallError('WRONG_KEY', 'Not this server’s key.', 'Open the link again.', 403);
      },
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    const result = await store.act('ticket.move', {});
    expect(result).toMatchObject({ code: 'INTERNAL' });
    await store.act('ticket.claim', {}, { quiet: true });
    expect(store.connection.value).toBe('locked');
  });

  it('lifts a change that changed nothing, says warnings, and offers to undo', async () => {
    const fake = fakeClient({
      'ticket.assign': () => answer({}, 'v1', false),
      'ticket.complete': () => answer({}, 'v2', true, ['1 of 2 criteria are not ticked.']),
      'activity.undo': () => answer({}, 'v3'),
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    await store.act(
      'ticket.assign',
      { id: 'CLA-1', assignee: 'ada' },
      { optimistic: [{ id: 'CLA-1', change: { assignee: 'ada' } }], done: 'Assigned.' },
    );
    expect(store.byId.value.get('CLA-1')?.assignee).toBeUndefined();
    expect(store.toasts.value).toEqual([]);
    await store.act(
      'ticket.complete',
      { id: 'CLA-1' },
      { done: 'Sent CLA-1 to review.', undo: true },
    );
    expect(store.toasts.value.map((t) => t.message)).toEqual([
      '1 of 2 criteria are not ticked.',
      'Sent CLA-1 to review.',
    ]);
    const undo = store.toasts.value[1]?.action;
    expect(undo?.label).toBe('Undo');
    undo?.run();
    await flush();
    expect(fake.calls.at(-1)).toEqual({ name: 'activity.undo', input: { change: 'E-v2' } });
    expect(store.toasts.value.at(-1)?.message).toBe('Undone.');
    store.dismiss(store.toasts.value[0]?.id ?? 0);
    expect(store.toasts.value).toHaveLength(2);
  });

  it('makes several steps as one change: in order, stopped at a refusal, undone together', async () => {
    let refuseRank = true;
    const fake = fakeClient({
      'ticket.assign': () => answer({}, 'v2'),
      'ticket.move': () => answer({}, 'v3'),
      'ticket.rank': () => {
        if (refuseRank) throw new CallError('STALE', 'The board moved on.', 'Try again.', 409);
        return answer({}, 'v4', false);
      },
      'activity.undo': () => answer({}, 'v5'),
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    const steps = [
      { name: 'ticket.assign', input: { id: 'CLA-1', assignee: 'ada' } },
      { name: 'ticket.move', input: { id: 'CLA-1', to: 'in_progress' } },
      { name: 'ticket.rank', input: { id: 'CLA-1', before: 'CLA-2' } },
    ];
    const optimistic = [
      { id: 'CLA-1', change: { assignee: 'ada', status: 'in_progress' as const } },
    ];

    // Refused at the third step: the picture goes back to the board, which shows the two done,
    // and those two can still be taken back.
    const refused = await store.actAll(steps, { optimistic, done: 'Moved.', undo: true });
    expect(refused).toMatchObject({ code: 'STALE' });
    expect(fake.calls.map((c) => c.name).slice(-3)).toEqual([
      'ticket.assign',
      'ticket.move',
      'ticket.rank',
    ]);
    expect(store.byId.value.get('CLA-1')?.status).toBe('todo');
    expect(store.toasts.value.map((t) => t.message)).toEqual([
      'The board moved on.',
      'What was done before that is kept.',
    ]);
    const kept = fake.calls.length;
    store.toasts.value[1]?.action?.run();
    await flush();
    expect(fake.calls.slice(kept)).toEqual([
      { name: 'activity.undo', input: { change: 'E-v3' } },
      { name: 'activity.undo', input: { change: 'E-v2' } },
    ]);

    // Accepted: one toast, and its undo takes back each step that changed something, by name,
    // newest first.
    refuseRank = false;
    for (const toast of store.toasts.value) store.dismiss(toast.id);
    const answers = await store.actAll(steps, { optimistic, done: 'Moved.', undo: true });
    expect(Array.isArray(answers) && answers.map((a) => a.version)).toEqual(['v2', 'v3', 'v4']);
    expect(store.byId.value.get('CLA-1')?.status).toBe('in_progress');
    expect(store.toasts.value.map((t) => t.message)).toEqual(['Moved.']);
    const before = fake.calls.length;
    store.toasts.value[0]?.action?.run();
    await flush();
    expect(fake.calls.slice(before)).toEqual([
      { name: 'activity.undo', input: { change: 'E-v3' } },
      { name: 'activity.undo', input: { change: 'E-v2' } },
    ]);
    expect(store.toasts.value.at(-1)?.message).toBe('Undone.');
  });

  it('offers no undo when nothing was done before a refusal, or no change was named', async () => {
    const fake = fakeClient({
      'ticket.move': () => {
        throw new CallError('STALE', 'The board moved on.', 'Try again.', 409);
      },
      'ticket.assign': () => answer({}, 'v2', true, [], []),
    });
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    fake.follower().board(board('v1', [card('CLA-1', 'a')]));
    await store.act('ticket.move', { id: 'CLA-1', to: 'done' }, { done: 'Moved.', undo: true });
    await store.act('ticket.assign', { id: 'CLA-1' }, { done: 'Assigned.', undo: true });
    expect(store.toasts.value.map((t) => [t.message, t.action?.label])).toEqual([
      ['The board moved on.', undefined],
      ['Assigned.', undefined],
    ]);
  });

  it('keeps at most five toasts', () => {
    const store = createStore(fakeClient().client);
    for (let i = 0; i < 8; i++) store.notify({ tone: 'info', message: `m${i}` });
    expect(store.toasts.value.map((t) => t.message)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7']);
  });

  it('announces others’ changes politely, one every two seconds, summing up a burst', async () => {
    const fake = fakeClient();
    const time = clock();
    const store = createStore(fake.client, {
      now: time.now,
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      announceMs: 2000,
    });
    store.start();
    await flush();
    fake.follower().board(board('v1', [card('CLA-1', 'a'), card('CLA-2', 'b')]));
    fake
      .follower()
      .patch(
        patch(
          'v1',
          'v2',
          [],
          [event('moved', 'agent:claude', 'CLA-1', { from: 'todo', to: 'in_review' })],
        ),
      );
    time.advance(0);
    expect(store.announcement.value).toBe('claude moved CLA-1 to In review');
    fake
      .follower()
      .patch(
        patch(
          'v2',
          'v3',
          [],
          [
            event('moved', 'agent:codex', 'CLA-2', { to: 'done' }),
            event('moved', 'agent:codex', 'CLA-1', { to: 'done' }),
            event('moved', 'agent:codex', 'CLA-3', { to: 'done' }),
          ],
        ),
      );
    time.advance(1999);
    expect(store.announcement.value).toBe('claude moved CLA-1 to In review');
    time.advance(1);
    expect(store.announcement.value).toBe('3 tickets moved');
    fake
      .follower()
      .patch(
        patch(
          'v3',
          'v4',
          [],
          [
            event('moved', 'ada', 'CLA-1', { to: 'todo' }),
            event('checkpointed', 'agent:claude', 'CLA-1'),
          ],
        ),
      );
    time.advance(5000);
    // Ada is the person at this page, and checkpoints are not announced.
    expect(store.announcement.value).toBe('3 tickets moved');
    fake
      .follower()
      .patch(
        patch(
          'v4',
          'v5',
          [],
          [
            event('moved', 'agent:claude', 'CLA-1', { to: 'done' }),
            event('commented', 'bharat', 'CLA-2', { text: 'hi' }),
          ],
        ),
      );
    time.advance(0);
    expect(store.announcement.value).toBe('2 changes on the board');
  });

  it('asks what needs you after the board settles, and counts each ticket once', async () => {
    const blocked = { id: 'CLA-1' };
    const fake = fakeClient({
      'activity.inbox': () =>
        answer(
          {
            blocked: [blocked],
            review: [{ id: 'CLA-2' }],
            mentions: [{ ticket: blocked, event: event('commented', 'bharat', 'CLA-1') }],
          },
          'v1',
          false,
        ),
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
    });
    store.start();
    expect(store.needsCount.value).toBe(0);
    // The count is of what the board still shows as waiting (lib/needs.ts), so the board
    // holds the two tickets the inbox names.
    fake
      .follower()
      .board(
        board('v1', [
          card('CLA-1', 'a', { status: 'blocked' }),
          card('CLA-2', 'b', { status: 'in_review' }),
        ]),
      );
    fake.follower().patch(patch('v1', 'v2', []));
    time.advance(300);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'activity.inbox')).toHaveLength(1);
    expect(store.needsCount.value).toBe(2);
  });

  it('asks for the runs with the board, again every two seconds while one is going', async () => {
    let going = 1;
    const fake = fakeClient({
      'run.list': () =>
        answer(
          {
            runs: [],
            total: 1,
            going,
            day: { ceiling: 20, spent: 0, reserved: 0, left: 20, frees: null },
            waiting: [],
          },
          'v1',
          false,
        ),
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
      runsMs: 2000,
    });
    const asked = () => fake.calls.filter((c) => c.name === 'run.list').length;
    store.start();
    fake.follower().board(board('v1', []));
    time.advance(300);
    await flush();
    expect(asked()).toBe(1);
    expect(store.runs.value).toMatchObject({ going: 1 });
    time.advance(2000);
    await flush();
    expect(asked()).toBe(2);
    // Once nothing is going, what runs spend and ask cannot change without the board changing.
    going = 0;
    time.advance(2000);
    await flush();
    expect(asked()).toBe(3);
    time.advance(10_000);
    await flush();
    expect(asked()).toBe(3);
    // An answer to a question asks again at once, without waiting for the board.
    store.refreshRuns();
    time.advance(0);
    await flush();
    expect(asked()).toBe(4);
    store.stop();
  });

  it('stops asking for runs once the server says this board keeps none', async () => {
    const fake = fakeClient({
      'run.list': () => {
        throw new CallError('NO_RUN', 'This board keeps no runs here.', 'Run it locally.', 404);
      },
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
    });
    store.start();
    fake.follower().board(board('v1', []));
    time.advance(300);
    await flush();
    expect(store.runs.value).toMatchObject({ code: 'NO_RUN' });
    fake.follower().patch(patch('v1', 'v2', []));
    store.refreshRuns();
    time.advance(5000);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'run.list')).toHaveLength(1);
    store.stop();
  });

  it("keeps what gh last said about the tickets' pull requests, by ticket (D-162)", async () => {
    let fails = false;
    const known = {
      ticket: 'APP-1',
      ref: 'https://github.com/acme/app/pull/41',
      number: 41,
      url: 'https://github.com/acme/app/pull/41',
      state: 'open',
      checks: 'failing',
      read: '2026-11-25T10:00:00.000Z',
    };
    const fake = fakeClient({
      'pr.list': () => {
        if (fails) throw new CallError('INTERNAL', 'Something broke.', 'Try again.', 500);
        return answer({ prs: [known] }, 'v1', false);
      },
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
    });
    store.start();
    expect(store.prs.value.size).toBe(0);
    fake.follower().board(board('v1', []));
    time.advance(300);
    await flush();
    expect(store.prs.value.get('APP-1')).toMatchObject({ number: 41, checks: 'failing' });
    // A failed answer keeps what the page showed.
    fails = true;
    fake.follower().patch(patch('v1', 'v2', []));
    time.advance(300);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'pr.list')).toHaveLength(2);
    expect(store.prs.value.get('APP-1')).toMatchObject({ number: 41 });
    store.stop();
  });

  it('keeps the chats, knows the open one on each ticket, and asks again while one is open (D-158)', async () => {
    let open = true;
    const chat = (fields: Record<string, unknown>) => ({
      role: 'ticket',
      actor: 'agent:claude',
      cwd: '/work',
      state: 'working',
      started: '2026-11-25T10:00:00.000Z',
      seen: '2026-11-25T10:01:00.000Z',
      calls: 3,
      live: true,
      ...fields,
    });
    const fake = fakeClient({
      'session.list': () =>
        answer(
          {
            chats: open
              ? [
                  chat({ id: 's2', ticket: 'APP-1', state: 'waiting' }),
                  chat({ id: 's1', ticket: 'APP-1' }),
                  chat({ id: 's3', ticket: 'APP-2', live: false, state: 'ended' }),
                  chat({ id: 's4', role: 'board' }),
                ]
              : [chat({ id: 's2', ticket: 'APP-1', live: false, state: 'ended' })],
            live: open ? 3 : 0,
            waiting: open ? 1 : 0,
          },
          'v1',
          false,
        ),
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
      chatsMs: 1000,
    });
    store.start();
    expect(store.chats.value).toBeUndefined();
    fake.follower().board(board('v1', []));
    time.advance(300);
    await flush();
    expect(store.chats.value?.live).toBe(3);
    // The first open chat on a ticket, as the list gives them; an ended one is on none.
    expect(store.chatOn.value.get('APP-1')?.id).toBe('s2');
    expect(store.chatOn.value.has('APP-2')).toBe(false);
    expect(store.chatOn.value.size).toBe(1);
    // While a chat is open, the chats are asked again without the board changing.
    open = false;
    time.advance(1000);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'session.list')).toHaveLength(2);
    expect(store.chatOn.value.size).toBe(0);
    // And with none open, not again until something happens.
    time.advance(5000);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'session.list')).toHaveLength(2);
    store.refreshChats();
    time.advance(0);
    await flush();
    expect(fake.calls.filter((c) => c.name === 'session.list')).toHaveLength(3);
    store.stop();
  });

  it('keeps what the server says about a simulated board, and nothing for a real one', async () => {
    const real = createStore(fakeClient().client, { setTimeout: clock().setTimeout });
    real.start();
    await flush();
    expect(real.me.value).toBe('ada');
    expect(real.simulation.value).toBeUndefined();

    const fake = fakeClient();
    fake.client.session = async () => ({
      actor: 'mira',
      version: '0.1.0',
      simulation: 'This is a simulation.',
    });
    const demo = createStore(fake.client, { setTimeout: clock().setTimeout });
    demo.start();
    await flush();
    expect(demo.simulation.value).toBe('This is a simulation.');
  });

  it('keeps who is signed in to a hosted board, and asks for a sign-in when nobody is', async () => {
    const hosted = fakeClient();
    hosted.client.session = async () => ({
      actor: 'sam',
      version: '0.1.0',
      account: { repo: 'acme/web', signedIn: true },
    });
    const signed = createStore(hosted.client, { setTimeout: clock().setTimeout });
    signed.start();
    await flush();
    expect(signed.account.value).toEqual({ repo: 'acme/web', signedIn: true });
    expect(signed.connection.value).not.toBe('locked');

    const out = fakeClient();
    out.client.session = async () => {
      throw new CallError('NOT_SIGNED_IN', 'Sign in.', 'With GitHub.', 401);
    };
    const nobody = createStore(out.client, { setTimeout: clock().setTimeout });
    nobody.start();
    await flush();
    expect(nobody.account.value).toEqual({ signedIn: false });
    expect(nobody.connection.value).toBe('locked');
    expect(createStore(fakeClient().client).account.value).toBeUndefined();
  });

  it('draws no control that changes a hosted board for a guest or a reader (D-178)', async () => {
    const changes = async (account: Account | undefined) => {
      const fake = fakeClient();
      fake.client.session = async () => ({
        actor: 'pat',
        version: '0.1.0',
        ...(account !== undefined && { account }),
      });
      const store = createStore(fake.client, { setTimeout: clock().setTimeout });
      store.start();
      await flush();
      return canChange({ store } as Clara);
    };
    expect(await changes(undefined)).toBe(true);
    expect(await changes({ repo: 'acme/web', signedIn: true })).toBe(true);
    expect(await changes({ repo: 'acme/web', signedIn: true, canChange: false })).toBe(false);
    expect(await changes({ repo: 'acme/web', signedIn: false })).toBe(false);
  });

  it('shows a locked page when the session is refused', async () => {
    const fake = fakeClient();
    fake.client.session = async () => {
      throw new CallError('NO_KEY', 'No key.', 'Open the link.', 401);
    };
    const store = createStore(fake.client, {
      setTimeout: clock().setTimeout,
      clearTimeout: () => {},
    });
    store.start();
    await flush();
    expect(store.connection.value).toBe('locked');
  });

  it('keeps a read-only board to itself: nobody on it, nothing asked, every change refused', async () => {
    const fake = fakeClient({
      'ticket.move': () => answer({}, 'v2'),
    });
    const time = clock();
    const store = createStore(fake.client, {
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      inboxMs: 300,
      runsMs: 2000,
      readOnly: { at: '2026-11-19T09:30:00Z', commit: '8f0fa5a1c2' },
    });
    store.start();
    fake.follower().board(board('v1', [card('APP-1', 'a')]));
    time.advance(10_000);
    await flush();
    // The page's reader is not the person who exported it, and holds nothing on the board.
    expect(store.me.value).toBeUndefined();
    expect(store.readOnly).toEqual({ at: '2026-11-19T09:30:00Z', commit: '8f0fa5a1c2' });
    expect(fake.calls.map((c) => c.name)).not.toContain('activity.inbox');
    expect(fake.calls.map((c) => c.name)).not.toContain('run.list');

    const refused = await store.act('ticket.move', { id: 'APP-1', to: 'done' });
    expect(refused).toBeInstanceOf(CallError);
    expect(refused).toMatchObject({ code: 'READ_ONLY' });
    expect(fake.calls.map((c) => c.name)).not.toContain('ticket.move');
    expect(store.toasts.value.at(-1)).toMatchObject({
      tone: 'error',
      message: 'This board is a snapshot, so nothing on it can be changed here.',
    });
    expect(store.board.value?.tickets[0]?.status).toBe('todo');
    store.stop();
  });
});
