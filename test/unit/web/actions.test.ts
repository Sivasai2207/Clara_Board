/** A person's changes to a ticket: shown at once, sent as the operation, with words and undo. */
import { afterEach, describe, expect, it } from 'vitest';
import type { Ask, Landed } from '../../../web/client/types.js';
import { CallError } from '../../../web/client/types.js';
import {
  answerAsk,
  answerTicket,
  approvedSaying,
  approveTicket,
  assigneeChoices,
  assignees,
  commentOn,
  moveTicket,
  openPicker,
  priorityChoices,
  requestChanges,
  setPriority,
  statusChoices,
  stopRun,
  takeWhy,
} from '../../../web/state/actions.js';
import { board, card, fakePage, flush } from './fakes.js';

let stop: (() => void) | undefined;
afterEach(() => stop?.());

async function setup(tickets = [card('CLA-1'), card('CLA-2', { type: 'epic' })]) {
  const page = fakePage(board(tickets));
  stop = page.stop;
  await flush();
  return page;
}

describe('moveTicket', () => {
  it('moves at once, holds an unheld ticket for the mover, and offers to undo', async () => {
    const { clara, calls } = await setup();
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    const done = moveTicket(clara, one, 'in_progress');
    expect(clara.store.byId.value.get('CLA-1')).toMatchObject({
      status: 'in_progress',
      assignee: 'ada',
    });
    await done;
    expect(calls.at(-1)).toEqual({
      name: 'ticket.move',
      input: { id: 'CLA-1', to: 'in_progress' },
    });
    expect(clara.store.toasts.value.at(-1)).toMatchObject({
      message: 'Moved CLA-1 to In progress.',
      action: { label: 'Undo' },
    });
  });

  it('never holds an epic, nor a ticket moved out of work', async () => {
    const { clara } = await setup();
    const epic = clara.store.byId.value.get('CLA-2');
    const one = clara.store.byId.value.get('CLA-1');
    if (epic === undefined || one === undefined) throw new Error('no card');
    void moveTicket(clara, epic, 'in_progress');
    expect(clara.store.byId.value.get('CLA-2')?.assignee).toBeUndefined();
    void moveTicket(clara, one, 'done');
    expect(clara.store.byId.value.get('CLA-1')?.assignee).toBeUndefined();
  });
});

describe('choices', () => {
  it('offers every status with the current one marked, and moves on choosing another', async () => {
    const { clara, calls } = await setup();
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    const choices = statusChoices(clara, one);
    expect(choices.map((c) => c.label)).toEqual([
      'Backlog',
      'Todo',
      'In progress',
      'Blocked',
      'In review',
      'Done',
    ]);
    expect(choices.filter((c) => c.current).map((c) => c.label)).toEqual(['Todo']);
    choices[1]?.run();
    expect(calls.filter((c) => c.name === 'ticket.move')).toHaveLength(0);
    choices[5]?.run();
    expect(calls.filter((c) => c.name === 'ticket.move')).toHaveLength(1);
  });

  it('uses the current scoped labels without changing assignment IDs or caching old open choices', async () => {
    const { clara, calls } = await setup();
    const original = clara.store.board.value;
    if (!original) throw Error('Missing initial board');
    const actor = 'gh.12345';
    clara.store.board.value = {
      ...original,
      config: { ...original.config, people: [actor] },
      assigneeLabels: { [actor]: { display: 'Sam (@sam-two)', login: 'sam-two' } },
    };
    expect(openPicker(clara, 'assignee', 'CLA-1')).toBe(true);
    const picker = clara.ui.picker.value;
    const choice = picker?.choices.find((c) => c.id === 'assignee-' + actor);
    expect(choice).toMatchObject({ label: 'Sam (@sam-two)', keywords: 'gh.12345 @sam-two' });
    await choice?.run();
    expect(calls.at(-1)).toEqual({
      name: 'ticket.assign',
      input: { id: 'CLA-1', assignee: actor },
    });
    clara.store.board.value = {
      ...original,
      config: { ...original.config, people: [] },
      assigneeLabels: {},
    };
    expect(picker?.choices.some((c) => c.id === 'assignee-' + actor)).toBe(false);
  });

  it('offers nobody, the people and the agents, and assigns or unassigns', async () => {
    const { clara, calls } = await setup([card('CLA-1', { assignee: 'bharat' })]);
    expect(assignees(clara)).toEqual(['ada', 'bharat', 'agent:claude']);
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    const choices = assigneeChoices(clara, one);
    expect(choices.map((c) => [c.label, c.group, c.hint, c.current])).toEqual([
      ['Nobody', undefined, undefined, false],
      ['ada', 'People', 'you', false],
      ['bharat', 'People', undefined, true],
      ['claude', 'Agents', undefined, false],
    ]);
    choices[3]?.run();
    expect(clara.store.byId.value.get('CLA-1')?.assignee).toBe('agent:claude');
    expect(calls.at(-1)).toEqual({
      name: 'ticket.assign',
      input: { id: 'CLA-1', assignee: 'agent:claude' },
    });
    choices[0]?.run();
    expect(calls.at(-1)).toEqual({ name: 'ticket.assign', input: { id: 'CLA-1', assignee: null } });
    expect(clara.store.byId.value.get('CLA-1')?.assignee).toBeUndefined();
  });

  it('sets a priority with words a person reads', async () => {
    const { clara, calls } = await setup();
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    expect(priorityChoices(clara, one).map((c) => c.label)).toEqual([
      'Urgent (P0)',
      'High (P1)',
      'Medium (P2)',
      'Low (P3)',
    ]);
    await setPriority(clara, one, 'p0');
    expect(calls.at(-1)).toEqual({ name: 'ticket.update', input: { id: 'CLA-1', priority: 'p0' } });
    expect(clara.store.toasts.value.at(-1)?.message).toBe('Set CLA-1 to Urgent (P0).');
  });

  it('sends the reason typed on the ticket with the next change, once, and only for that ticket', async () => {
    const { clara, calls } = await setup();
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    clara.ui.why.value = { id: 'CLA-2', text: 'Not this one' };
    await setPriority(clara, one, 'p1');
    expect(calls.at(-1)?.input).toEqual({ id: 'CLA-1', priority: 'p1' });
    expect(clara.ui.why.value).toEqual({ id: 'CLA-2', text: 'Not this one' });

    clara.ui.why.value = { id: 'CLA-1', text: '  The launch moved up  ' };
    await setPriority(clara, one, 'p0');
    expect(calls.at(-1)?.input).toEqual({
      id: 'CLA-1',
      priority: 'p0',
      why: 'The launch moved up',
    });
    expect(clara.ui.why.value).toBeUndefined();

    await setPriority(clara, one, 'p2');
    expect(calls.at(-1)?.input).toEqual({ id: 'CLA-1', priority: 'p2' });
  });

  it('takes no reason from a line left blank', async () => {
    const { clara } = await setup();
    clara.ui.why.value = { id: 'CLA-1', text: '   ' };
    expect(takeWhy(clara, 'CLA-1')).toEqual({});
    expect(clara.ui.why.value).toBeUndefined();
  });
});

describe('answering, reviewing and replying', () => {
  it('answers a blocker: back in progress at once, the question gone, and true once taken', async () => {
    const { clara, calls } = await setup([
      card('CLA-1', { status: 'blocked', assignee: 'agent:claude', blocked_question: 'Which?' }),
    ]);
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    const taken = answerTicket(clara, one, 'The second.');
    expect(clara.store.byId.value.get('CLA-1')).toMatchObject({ status: 'in_progress' });
    expect(clara.store.byId.value.get('CLA-1')?.blocked_question).toBeUndefined();
    expect(await taken).toBe(true);
    expect(calls.at(-1)).toEqual({
      name: 'ticket.answer',
      input: { id: 'CLA-1', answer: 'The second.' },
    });
    expect(clara.store.toasts.value.at(-1)?.message).toBe(
      'Answered CLA-1; it is back in progress.',
    );
  });

  it('approves and requests changes as the operations, each shown at once', async () => {
    const { clara, calls } = await setup([
      card('CLA-1', { status: 'in_review', assignee: 'agent:claude' }),
      card('CLA-2', { status: 'in_review', assignee: 'agent:claude' }),
    ]);
    const [one, two] = ['CLA-1', 'CLA-2'].map((id) => clara.store.byId.value.get(id));
    if (one === undefined || two === undefined) throw new Error('no card');
    const approved = approveTicket(clara, one);
    expect(clara.store.byId.value.get('CLA-1')?.status).toBe('done');
    expect(await approved).toBe(true);
    const sent = requestChanges(clara, two, 'Cover the empty case.');
    expect(clara.store.byId.value.get('CLA-2')?.status).toBe('in_progress');
    expect(await sent).toBe(true);
    expect(calls.slice(-2)).toEqual([
      { name: 'ticket.approve', input: { id: 'CLA-1' } },
      { name: 'ticket.request_changes', input: { id: 'CLA-2', note: 'Cover the empty case.' } },
    ]);
  });

  it('comments, and says false when the board refuses, putting the card back', async () => {
    const page = fakePage(
      board([card('CLA-1', { status: 'in_review', assignee: 'agent:claude' })]),
      (name) => {
        if (name === 'ticket.approve') {
          throw new CallError('APPROVE_STATUS', 'CLA-1 is done, not in review.', 'Reload.', 409);
        }
        return {};
      },
    );
    stop = page.stop;
    await flush();
    const { clara, calls } = page;
    const one = clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    expect(await commentOn(clara, one, '@bharat over to you')).toBe(true);
    expect(calls.at(-1)).toEqual({
      name: 'ticket.comment',
      input: { id: 'CLA-1', text: '@bharat over to you' },
    });
    expect(await approveTicket(clara, one)).toBe(false);
    expect(clara.store.byId.value.get('CLA-1')?.status).toBe('in_review');
  });
});

describe('approving, and where the work went', () => {
  const pr = (url: string, existed = false): Extract<Landed, { how: 'pr' }> => ({
    how: 'pr',
    branch: 'clara/CLA-1',
    url,
    existed,
  });

  it('says what landing did, in the words `clara approve` uses', () => {
    expect(
      approvedSaying('CLA-1', {
        how: 'merge',
        branch: 'clara/CLA-1',
        base: 'main',
        commit: 'a1b2c3d',
        deleted: true,
      }),
    ).toBe('Approved CLA-1 and merged it into main.');
    expect(approvedSaying('CLA-1', pr('https://github.com/acme/app/pull/7'))).toBe(
      'Approved CLA-1 and opened a pull request.',
    );
    expect(approvedSaying('CLA-1', pr('https://github.com/acme/app/pull/7', true))).toBe(
      'Approved CLA-1; its pull request was open already.',
    );
    expect(
      approvedSaying('CLA-1', { how: 'none', why: 'on_approve is none', expected: true }),
    ).toBe('Approved CLA-1; it is done.');
    expect(approvedSaying('CLA-1', undefined)).toBe('Approved CLA-1; it is done.');
  });

  async function approveWith(landed: Landed | undefined) {
    const page = fakePage(
      board([card('CLA-1', { status: 'in_review', assignee: 'agent:claude' })]),
      (name) => (name === 'ticket.approve' ? (landed === undefined ? {} : { landed }) : {}),
    );
    stop = page.stop;
    await flush();
    const one = page.clara.store.byId.value.get('CLA-1');
    if (one === undefined) throw new Error('no card');
    expect(await approveTicket(page.clara, one)).toBe(true);
    return page.clara.store.toasts.value.at(-1);
  }

  it('offers to open the pull request it opened, and says what was left to do', async () => {
    const toast = await approveWith({
      ...pr('https://github.com/acme/app/pull/7'),
      left: 'The branch is kept until the pull request merges.',
    });
    expect(toast).toMatchObject({
      message: 'Approved CLA-1 and opened a pull request.',
      hint: 'The branch is kept until the pull request merges.',
    });
    expect(toast?.action?.label).toBe('Open pull request');
  });

  it('opens nothing that is not a web address, whatever gh printed', async () => {
    for (const url of ['javascript:alert(1)', 'http://example.com/pull/7', 'see the output']) {
      const toast = await approveWith(pr(url));
      expect(toast?.message).toBe('Approved CLA-1 and opened a pull request.');
      expect(toast?.action).toBeUndefined();
      stop?.();
    }
  });

  it('says only that it is done when nothing landed, with no hint', async () => {
    const toast = await approveWith({ how: 'none', why: 'Run from the web.', expected: true });
    expect(toast).toMatchObject({ message: 'Approved CLA-1; it is done.' });
    expect(toast?.hint).toBeUndefined();
    expect((await approveWith(undefined))?.message).toBe('Approved CLA-1; it is done.');
  });
});

describe('answerAsk', () => {
  const ask: Ask = {
    v: 1,
    id: '01JD3K5Q7Z8X2M4N6P8R0T2V4W',
    run: '01JD3K5Q7Z8X2M4N6P8R0T2V4X',
    ticket: 'CLA-1',
    agent: 'agent:claude',
    tool: 'Bash',
    input: '{"command":"curl -s https://example.com/schema.json"}',
    asked: '2026-11-17T12:00:00.000Z',
    answer: null,
  };

  it('answers the one question named, says so by the agent’s name, and asks for the runs again', async () => {
    const { clara, calls } = await setup([card('CLA-1', { status: 'in_progress' })]);
    expect(await answerAsk(clara, ask, true)).toBe(true);
    expect(calls.filter((c) => c.name === 'run.answer')).toEqual([
      { name: 'run.answer', input: { id: 'CLA-1', allow: true, ask: ask.id } },
    ]);
    expect(clara.store.toasts.value.at(-1)?.message).toBe('Allowed claude on CLA-1.');
    await flush();
    expect(calls.at(-1)?.name).toBe('run.list');
    expect(await answerAsk(clara, ask, false)).toBe(true);
    expect(clara.store.toasts.value.at(-1)?.message).toBe('Denied claude on CLA-1.');
  });

  it('says false when the question was answered already, and still asks for the runs', async () => {
    const page = fakePage(board([card('CLA-1', { status: 'in_progress' })]), (name) => {
      if (name === 'run.answer') {
        throw new CallError('NO_ASK', 'No question is waiting.', 'Someone answered it.', 409);
      }
      return {};
    });
    stop = page.stop;
    await flush();
    expect(await answerAsk(page.clara, ask, true)).toBe(false);
    await flush();
    expect(page.calls.at(-1)?.name).toBe('run.list');
    expect(page.clara.store.toasts.value.at(-1)?.message).not.toMatch(/^Allowed/);
  });
});

describe('stopRun', () => {
  const run = { id: '01JD3K5Q7Z8X2M4N6P8R0T2V4X', ticket: 'CLA-1' };

  it('asks for the run to stop by its id, says so, and asks for the runs again', async () => {
    const { clara, calls } = await setup([card('CLA-1', { status: 'in_progress' })]);
    expect(await stopRun(clara, run)).toBe(true);
    expect(calls.filter((c) => c.name === 'run.stop')).toEqual([
      { name: 'run.stop', input: { run: run.id } },
    ]);
    expect(clara.store.toasts.value.at(-1)?.message).toMatch(/^Asked CLA-1's run to stop/);
    await flush();
    expect(calls.at(-1)?.name).toBe('run.list');
  });

  it('says false when the run ended first', async () => {
    const page = fakePage(board([card('CLA-1', { status: 'in_progress' })]), (name) => {
      if (name === 'run.stop') {
        throw new CallError('NO_RUN', 'The run has ended already.', 'See its record.', 409);
      }
      return {};
    });
    stop = page.stop;
    await flush();
    expect(await stopRun(page.clara, run)).toBe(false);
    expect(page.clara.store.toasts.value.at(-1)?.message).not.toMatch(/^Asked/);
  });
});
