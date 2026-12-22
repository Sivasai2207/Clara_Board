/**
 * The Claude Code chats on this machine (D-158): `session.begin` and `session.end` record a
 * chat `clara start` opens and closes, with a `chat_started` and a `chat_ended` event on its
 * ticket, and `session.list` shows them, the open ones first. A chat whose process stopped
 * saying it runs no longer counts as open.
 */
import { describe, expect, it } from 'vitest';
import { CHAT_GONE_MS, chatIsLive, chatStore } from '../../../library/conductor/chats.js';
import type { Chat } from '../../../library/model/session.js';
import { sessionBegin, sessionEnd, sessionList } from '../../../library/ops/chats.js';
import { AGENT, PERSON, testBoard } from '../../helpers/board.js';

const FIRST = '01J9ZK3V0QF3M7S9W2X4Y6Z8A0';
const SECOND = '01J9ZK3V0QF3M7S9W2X4Y6Z8B0';
const UUID = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

function begin(chat: string, id?: string, extra: Record<string, unknown> = {}) {
  return {
    chat,
    role: id === undefined ? 'board' : 'ticket',
    ...(id !== undefined && { id }),
    cwd: '/home/dev/app',
    host: 'laptop',
    pid: 4242,
    ...extra,
  };
}

describe('session.begin', () => {
  it("records a ticket's chat and a chat_started event on the ticket", async () => {
    const board = testBoard();
    const id = await board.create('Cache the board between commands');
    const { value, events } = await board.run(
      sessionBegin,
      AGENT,
      begin(FIRST, id, {
        model: 'sonnet',
        effort: 'xhigh',
        claude_session: UUID,
        branch: `clara/${id}-cache`,
      }),
    );
    expect(value.chat).toMatchObject({
      id: FIRST,
      role: 'ticket',
      ticket: id,
      actor: AGENT,
      model: 'sonnet',
      effort: 'xhigh',
      state: 'working',
      calls: 0,
    });
    expect(events.map((event) => [event.kind, event.ticket, event.data])).toEqual([
      [
        'chat_started',
        id,
        { chat: FIRST, model: 'sonnet', effort: 'xhigh', branch: `clara/${id}-cache` },
      ],
    ]);
    // The record is kept on this machine, once the event is in the log.
    expect(await chatStore(board.local).get(FIRST)).toEqual(value.chat);
  });

  it('records a board chat with no event', async () => {
    const board = testBoard();
    const { events, changed } = await board.run(sessionBegin, PERSON, begin(SECOND));
    expect(events).toEqual([]);
    expect(changed).toBe(false);
    expect((await chatStore(board.local).get(SECOND))?.role).toBe('board');
  });

  it('refuses a model or effort Claude Code does not take', async () => {
    const board = testBoard();
    const id = await board.create('Cache the board');
    for (const extra of [
      { model: 'gpt-5' },
      { model: 'sonnet; rm -rf /' },
      { model: 'claude-' },
      { effort: 'extreme' },
    ]) {
      const error = await board.refuse(sessionBegin, AGENT, begin(FIRST, id, extra));
      expect(error.code, JSON.stringify(extra)).toBe('INVALID_INPUT');
    }
    expect(await chatStore(board.local).get(FIRST)).toBeUndefined();
  });

  it("records another agent's chat with that agent's own model, and checks its effort (D-169)", async () => {
    const board = testBoard();
    const id = await board.create('Cache the board');
    const extra = { agent: 'codex', model: 'gpt-5-codex', effort: 'xhigh' };
    const { events } = await board.run(sessionBegin, AGENT, begin(FIRST, id, extra));
    expect(events[0]?.data).toMatchObject(extra);
    expect(await chatStore(board.local).get(FIRST)).toMatchObject(extra);
    for (const bad of [
      { agent: 'codex', effort: 'max' },
      { agent: 'gemini', effort: 'low' },
      { agent: 'codex', model: 'gpt 5' },
      { agent: 'opencode' },
    ]) {
      const error = await board.refuse(sessionBegin, AGENT, begin(SECOND, id, bad));
      expect(error.code, JSON.stringify(bad)).toBe('INVALID_INPUT');
    }
  });
});

describe('session.end', () => {
  it('ends the chat and records how long it was open', async () => {
    const board = testBoard();
    const id = await board.create('Cache the board');
    await board.run(sessionBegin, AGENT, begin(FIRST, id, { model: 'opus' }));
    board.env.advance(10 * 60 * 1000);
    const { value, events } = await board.run(sessionEnd, AGENT, { chat: FIRST, exit_code: 0 });
    expect(value.chat).toMatchObject({ state: 'ended', exit_code: 0 });
    expect(events).toHaveLength(1);
    const [ended] = events;
    expect(ended?.kind).toBe('chat_ended');
    expect(ended?.ticket).toBe(id);
    expect(ended?.data).toMatchObject({ chat: FIRST, calls: 0, model: 'opus' });
    expect(ended?.data?.duration_s).toBeGreaterThanOrEqual(600);
    expect((await chatStore(board.local).get(FIRST))?.state).toBe('ended');
  });

  it('does nothing for a chat it does not know', async () => {
    const board = testBoard();
    const { value, events } = await board.run(sessionEnd, AGENT, { chat: SECOND });
    expect(value).toEqual({});
    expect(events).toEqual([]);
  });
});

describe('session.list', () => {
  it('lists the open chats first, and counts the ones waiting for the person', async () => {
    const board = testBoard();
    const id = await board.create('Cache the board');
    await board.run(sessionBegin, AGENT, begin(FIRST, id));
    await board.run(sessionEnd, AGENT, { chat: FIRST });
    await board.run(sessionBegin, PERSON, begin(SECOND));
    await chatStore(board.local).update(SECOND, (chat) => ({ ...chat, state: 'waiting' }));
    const { value } = await board.run(sessionList, PERSON);
    expect(value.chats.map((chat) => [chat.id, chat.live])).toEqual([
      [SECOND, true],
      [FIRST, false],
    ]);
    expect(value).toMatchObject({ live: 1, waiting: 1 });
    const live = await board.run(sessionList, PERSON, { live: true });
    expect(live.value.chats.map((chat) => chat.id)).toEqual([SECOND]);
    const mine = await board.run(sessionList, PERSON, { ticket: id.split('-')[1] });
    expect(mine.value.chats.map((chat) => chat.id)).toEqual([FIRST]);
  });

  it('reports a record it cannot read and lists the rest', async () => {
    const board = testBoard();
    await board.run(sessionBegin, PERSON, begin(FIRST));
    await board.local.set('sessions/broken.json', '{ not json');
    const { value, warnings } = await board.run(sessionList, PERSON);
    expect(value.chats.map((chat) => chat.id)).toEqual([FIRST]);
    expect(value.hasTicketChat).toBe(false);
    expect(warnings.join('\n')).toContain('sessions/broken.json');
  });

  it('keeps the checkout-wide ticket-chat fact through display limits, filters, and board-only history', async () => {
    const board = testBoard();
    const ticket = await board.create('Old ticket chat');
    const store = chatStore(board.local);
    const before = await board.run(sessionList, PERSON);
    expect(before.value.hasTicketChat).toBe(false);
    await board.run(sessionBegin, AGENT, begin(FIRST, ticket));
    await board.run(sessionEnd, AGENT, { chat: FIRST });
    const onlyEnded = await board.run(sessionList, PERSON, { live: true });
    expect(onlyEnded.value).toMatchObject({ chats: [], hasTicketChat: true });
    const started = (await board.run(sessionBegin, PERSON, begin(SECOND))).value.chat;
    for (let count = 1; count <= 501; count++) {
      if (count > 1) await store.save({ ...started, id: `01Z${String(count).padStart(23, '0')}` });
      if (![99, 100, 101, 501].includes(count)) continue;
      const page = await board.run(sessionList, PERSON, { limit: 100 });
      expect(page.value.hasTicketChat).toBe(true);
      expect(page.value.chats.some((chat) => chat.role === 'ticket')).toBe(count < 100);
    }
    const filtered = await board.run(sessionList, PERSON, { limit: 1, live: true });
    expect(filtered.value.hasTicketChat).toBe(true);
    expect(filtered.value.chats.map((chat) => chat.role)).toEqual(['board']);
  });

  it('lists nothing on a board with no local folder', async () => {
    const board = testBoard();
    const { local: _, ...session } = board.session;
    const { execute } = await import('../../../library/ops/engine.js');
    const { value } = await execute(sessionList, session, PERSON, {});
    expect(value).toEqual({ chats: [], live: 0, waiting: 0 });
  });
});

describe('chatIsLive', () => {
  const chat: Chat = {
    v: 1,
    id: FIRST,
    role: 'board',
    actor: PERSON,
    cwd: '/home/dev/app',
    host: 'laptop',
    pid: 4242,
    state: 'working',
    started: '2026-11-16T09:00:00Z',
    seen: '2026-11-16T09:00:00Z',
    beat: '2026-11-16T09:00:00Z',
    calls: 0,
  };
  const at = (ms: number) => new Date(Date.parse(chat.beat) + ms);

  it('counts a chat as open until its process misses three beats', () => {
    expect(chatIsLive(chat, at(0))).toBe(true);
    expect(chatIsLive(chat, at(CHAT_GONE_MS - 1))).toBe(true);
    expect(chatIsLive(chat, at(CHAT_GONE_MS))).toBe(false);
  });

  it('never counts an ended chat as open', () => {
    expect(chatIsLive({ ...chat, state: 'ended' }, at(0))).toBe(false);
    expect(chatIsLive({ ...chat, ended: chat.beat }, at(0))).toBe(false);
  });
});
