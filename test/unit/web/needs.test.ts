/** What needs the person: the inbox, less what the live board has moved past. */
import { describe, expect, it } from 'vitest';
import type { Ask, Card, Event } from '../../../web/client/types.js';
import { countNeeds, type Inbox, NOTHING_NEEDED, needsOf } from '../../../web/lib/needs.js';
import { card } from './fakes.js';

const ticket = (id: string) => ({ id }) as Inbox['blocked'][number];
const said = (ticketId: string, actor: string, ts: string, kind = 'commented'): Event =>
  ({ id: `${ticketId}-${ts}`, ts, actor, kind, ticket: ticketId, data: {} }) as Event;
const cardsOf = (...cards: Card[]) => new Map(cards.map((one) => [one.id, one]));
const ask = (id: string, ticketId: string, asked: string): Ask => ({
  v: 1,
  id,
  run: '01JRUN000000000000000000R1',
  ticket: ticketId,
  agent: 'claude',
  tool: 'Bash',
  input: '{"command":"npm test"}',
  asked,
  answer: null,
});

describe('needsOf', () => {
  it('is nothing until the inbox has answered', () => {
    expect(needsOf(undefined, new Map(), [], 'ada')).toBe(NOTHING_NEEDED);
  });

  it('puts what agents ask leave to do first, oldest first, even before the inbox answers', () => {
    const later = ask('01JASK000000000000000000A2', 'CLA-2', '2026-11-18T09:10:00.000Z');
    const sooner = ask('01JASK000000000000000000A1', 'CLA-1', '2026-11-18T09:00:00.000Z');
    expect(needsOf(undefined, new Map(), [], 'ada', [later, sooner]).asks).toEqual([sooner, later]);
    const inbox: Inbox = { blocked: [], review: [], mentions: [] };
    expect(needsOf(inbox, new Map(), [], 'ada', [later, sooner]).asks).toEqual([sooner, later]);
  });

  it('keeps what the board still shows as waiting, and leaves out what has moved on', () => {
    const inbox: Inbox = {
      blocked: [ticket('CLA-1'), ticket('CLA-2'), ticket('CLA-404')],
      review: [ticket('CLA-3'), ticket('CLA-4')],
      mentions: [],
    };
    const cards = cardsOf(
      card('CLA-1', { status: 'blocked' }),
      // Answered on this page: back in progress before the inbox is asked again.
      card('CLA-2', { status: 'in_progress' }),
      card('CLA-3', { status: 'in_review' }),
      // Approved: done.
      card('CLA-4', { status: 'done' }),
    );
    const needs = needsOf(inbox, cards, [], 'ada');
    expect(needs.questions).toEqual([]);
    expect(needs.blockers.map((one) => one.id)).toEqual(['CLA-1']);
    expect(needs.reviews.map((one) => one.id)).toEqual(['CLA-3']);
  });

  it('separates genuine questions and legacy reasons from whitespace-only manual blocks', () => {
    const inbox: Inbox = {
      blocked: ['CLA-1', 'CLA-2', 'CLA-3'].map((id) => ticket(id)),
      review: [],
      mentions: [],
    };
    const needs = needsOf(
      inbox,
      cardsOf(
        card('CLA-1', { status: 'blocked', blocked_question: '  Which branch? ' }),
        card('CLA-2', {
          status: 'blocked',
          blocked_question: ' ',
          blocked_reason: 'Need decision',
        }),
        card('CLA-3', { status: 'blocked', blocked_question: ' ', blocked_reason: ' ' }),
      ),
      [],
      'ada',
    );
    expect(needs.questions.map((c) => c.id)).toEqual(['CLA-1', 'CLA-2']);
    expect(needs.blockers.map((c) => c.id)).toEqual(['CLA-3']);
  });

  it('drops a mention the person has acted on since, and puts the newest first', () => {
    const older = said('CLA-1', 'bharat', '2026-11-18T08:00:00.000Z');
    const newer = said('CLA-2', 'bharat', '2026-11-18T09:00:00.000Z');
    const answered = said('CLA-3', 'bharat', '2026-11-18T08:30:00.000Z');
    const inbox: Inbox = {
      blocked: [],
      review: [],
      mentions: [
        { ticket: ticket('CLA-1'), event: older },
        { ticket: ticket('CLA-2'), event: newer },
        { ticket: ticket('CLA-3'), event: answered },
      ],
    };
    const cards = cardsOf(card('CLA-1'), card('CLA-2'), card('CLA-3'));
    const events = [
      // Ada replied on CLA-3 after the mention; her change to CLA-1 came before it.
      said('CLA-3', 'ada', '2026-11-18T08:45:00.000Z'),
      said('CLA-1', 'ada', '2026-11-18T07:00:00.000Z', 'moved'),
      // Someone else's reply settles nothing for Ada.
      said('CLA-2', 'bharat', '2026-11-18T09:30:00.000Z'),
    ];
    const needs = needsOf(inbox, cards, events, 'ada');
    expect(needs.mentions.map((one) => one.card.id)).toEqual(['CLA-2', 'CLA-1']);
  });
});

describe('countNeeds', () => {
  it('counts each ticket once, whatever it is waiting for', () => {
    const one = card('CLA-1', { status: 'blocked' });
    const two = card('CLA-2', { status: 'in_review' });
    expect(
      countNeeds({
        asks: [ask('01JASK000000000000000000A1', 'CLA-1', '2026-11-18T08:05:00.000Z')],
        questions: [],
        blockers: [one],
        reviews: [two],
        mentions: [{ card: one, event: said('CLA-1', 'bharat', '2026-11-18T08:00:00.000Z') }],
      }),
    ).toBe(2);
    expect(countNeeds(NOTHING_NEEDED)).toBe(0);
  });
});
