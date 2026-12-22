/**
 * What needs you (SPEC D7): what agents still going ask leave to do (D8, D-107), the questions
 * agents are blocked on, the work waiting for your review, and the comments that mention you,
 * each answered where it stands. An answer takes
 * one click and one text box; approving takes one click. Everything here is in the warm
 * colour's meaning (docs/DESIGN.md, "Colour"), so it is the one view drawn mostly in it.
 *
 * Ticket text is written by agents and strangers, so it is shown as plain text, never as
 * markup.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Card, Event } from '../../client/types.js';
import { AskItem } from '../../components/ask.js';
import { BlockedReply, Reply } from '../../components/reply.js';
import { Actor, Button, EmptyState, Hidden, Skeleton, Time } from '../../components/ui.js';
import { CheckIcon, StatusIcon } from '../../icons.js';
import { actorName, criteriaMet, isAgent } from '../../lib/format.js';
import { blockerQuestion } from '../../lib/needs.js';
import { approveTicket, commentOn, requestChanges } from '../../state/actions.js';
import { useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { formatRoute } from '../../state/router.js';

/** The newest event of a kind on a ticket, from the events this page has seen. */
function newest(events: readonly Event[], ticket: string, kind: string): Event | undefined {
  return events.find((event) => event.ticket === ticket && event.kind === kind);
}

/** The first line of a note, for a one-line summary of it. */
function firstLine(text: string | undefined): string | undefined {
  const line = text
    ?.split('\n')
    .map((part) => part.replace(/^[#>*\-\s]+/, '').trim())
    .find((part) => part !== '');
  return line;
}

function textOf(event: Event | undefined, key: string): string | undefined {
  const value = event?.data?.[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** One thing waiting: who and when on the first line, then the ticket, then what it asks. */
function Need({
  card,
  who,
  says,
  when,
  children,
}: {
  card: Card;
  who: string | undefined;
  says: string;
  when: string;
  children: ComponentChildren;
}) {
  const { store } = useClara();
  return (
    <li class="need">
      <p class="need-by">
        {who === undefined ? null : <Actor actor={who} />}
        <span>{says}</span>
        <span class="need-when">
          <Time iso={when} now={store.clock.value} />
        </span>
      </p>
      <p class="need-ticket">
        <StatusIcon status={card.status} size={14} />
        <span class="need-id">{card.id}</span>
        <span class="need-title">{card.title}</span>
      </p>
      {children}
    </li>
  );
}

function Question({ card, readOnly }: { card: Card; readOnly: boolean }) {
  const clara = useClara();
  const me = clara.store.me.value;
  const blocked = newest(clara.store.events.value, card.id, 'blocked');
  const question = blockerQuestion(card);
  return (
    <Need
      card={card}
      who={blocked?.actor ?? card.assignee}
      says={question === undefined ? 'is blocked' : 'asks'}
      when={blocked?.ts ?? card.updated}
    >
      <p class="need-question">
        <Hidden>
          {card.id}
          {question === undefined ? ' is blocked: ' : ' asks: '}
        </Hidden>
        {question ?? 'Blocked, with no question given. A status note keeps it blocked.'}
      </p>
      {readOnly ? null : me === undefined || isAgent(me) ? (
        <p class="need-note">Only a person answers a question.</p>
      ) : (
        <BlockedReply card={card} />
      )}
    </Need>
  );
}

function Review({ card, readOnly }: { card: Card; readOnly: boolean }) {
  const clara = useClara();
  const me = clara.store.me.value;
  const [approving, setApproving] = useState(false);
  const completed = newest(clara.store.events.value, card.id, 'completed');
  const author = completed?.actor ?? card.assignee;
  const summary = textOf(completed, 'summary') ?? firstLine(card.handoff);
  const own = me !== undefined && (author === me || card.assignee === me);
  const { done, total } = card.criteria;
  return (
    <Need card={card} who={author} says="sent this for review" when={completed?.ts ?? card.updated}>
      {summary === undefined ? null : <p class="need-text">{summary}</p>}
      <p class="need-facts">
        {criteriaMet(done, total)}
        {own && !readOnly
          ? ' This is your own work: approving it is recorded as a self-approval.'
          : null}
      </p>
      {!readOnly && (
        <Reply
          draft={`changes:${card.id}`}
          open="Request changes"
          label={`What to change on ${card.id}`}
          placeholder="What to change; the holder keeps the ticket"
          send="Request changes"
          onSend={(note) => requestChanges(clara, card, note)}
          beside={
            <Button
              size="sm"
              kind="primary"
              icon={<CheckIcon size={14} />}
              disabled={approving}
              onClick={async () => {
                setApproving(true);
                await approveTicket(clara, card);
                setApproving(false);
              }}
            >
              Approve
            </Button>
          }
          after={
            <a
              class="button button-quiet button-sm"
              href={formatRoute({ view: 'review', params: { ticket: card.id } })}
            >
              Changes and checks
            </a>
          }
        />
      )}
    </Need>
  );
}

function Mention({ card, event, readOnly }: { card: Card; event: Event; readOnly: boolean }) {
  const clara = useClara();
  return (
    <Need card={card} who={event.actor} says="mentioned you" when={event.ts}>
      <p class="need-text need-comment">{textOf(event, 'text') ?? ''}</p>
      {!readOnly && (
        <Reply
          draft={`reply:${card.id}:${event.id}`}
          open="Reply"
          label={`Reply on ${card.id} to ${actorName(event.actor)}`}
          placeholder={`Reply on ${card.id}; @name brings someone in`}
          onSend={(text) => commentOn(clara, card, text)}
        />
      )}
    </Need>
  );
}

function Section({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count: number;
  children: ComponentChildren;
}) {
  if (count === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h2 class="needs-heading" id={id}>
        {title} <span class="needs-count">{count}</span>
      </h2>
      <ul class="needs-list">{children}</ul>
    </section>
  );
}

export function NeedsView() {
  const { store } = useClara();
  const org = organizationProject();
  const account = store.account.value;
  // The server's account describes the effective archive of both workspace and project.
  const readOnly =
    !!org && !(account?.signedIn && account.archived === false && account.canChange !== false);
  // Until the inbox first answers there is nothing to say either way.
  const { asks, questions, blockers, reviews, mentions } = store.needs.value;
  if (store.inbox.value === undefined && asks.length === 0) {
    return (
      <div class="needs" aria-busy="true">
        <Skeleton />
      </div>
    );
  }
  if (asks.length + questions.length + blockers.length + reviews.length + mentions.length === 0) {
    return (
      <div class="needs">
        <EmptyState
          title="Nothing needs you."
          action={
            <a class="button button-secondary" href={formatRoute({ view: 'board', params: {} })}>
              Back to the board
            </a>
          }
        >
          What agents ask leave to do, questions, blocked tickets, work waiting for your review and
          comments that mention you collect here.
        </EmptyState>
      </div>
    );
  }
  return (
    <div class="needs">
      <Section id="needs-asks" title="Agents asking" count={asks.length}>
        {asks.map((ask) => (
          <AskItem key={ask.id} ask={ask} readOnly={readOnly} />
        ))}
      </Section>
      <Section id="needs-questions" title="Questions" count={questions.length}>
        {questions.map((card) => (
          <Question key={card.id} card={card} readOnly={readOnly} />
        ))}
      </Section>
      <Section id="needs-blockers" title="Blocked tickets" count={blockers.length}>
        {blockers.map((card) => (
          <Question key={card.id} card={card} readOnly={readOnly} />
        ))}
      </Section>
      <Section id="needs-reviews" title="Waiting for your review" count={reviews.length}>
        {reviews.map((card) => (
          <Review key={card.id} card={card} readOnly={readOnly || (!!org && !org.admin)} />
        ))}
      </Section>
      <Section id="needs-mentions" title="Mentions" count={mentions.length}>
        {mentions.map(({ card, event }) => (
          <Mention key={event.id} card={card} event={event} readOnly={readOnly} />
        ))}
      </Section>
    </div>
  );
}
