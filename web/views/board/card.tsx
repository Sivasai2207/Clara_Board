/**
 * A ticket on the board (docs/DESIGN.md, "Card"): its id and title, then how far along it is,
 * its priority, points, labels and holder. An agent's card has the agent's hue down its left
 * edge and a live line saying what it is doing, or what its chat is doing (D-158), warm when
 * Claude waits for the person. Its pull request shows as a chip with its state, and the model
 * a chat on it opens with beside it. A blocked card shows its question in the warm tint with
 * an answer one click away.
 *
 * The card and its answer box are siblings in one list item, not one inside the other, so a
 * reader never meets a text field inside a button.
 */
import type { TargetedKeyboardEvent, TargetedPointerEvent } from 'preact';
import type { Card } from '../../client/types.js';
import { knownFor, pullRequestTone, pullRequestWords } from '../../components/pull-request.js';
import { BlockedReply } from '../../components/reply.js';
import { Chip, Hidden, Mark, Time } from '../../components/ui.js';
import { CheckIcon, PriorityIcon } from '../../icons.js';
import { liveLine } from '../../lib/events.js';
import { actorName, isAgent, priorityLabel, statusLabel } from '../../lib/format.js';
import { hueOf } from '../../lib/hue.js';
import { blockerQuestion } from '../../lib/needs.js';
import { canChange, useClara } from '../../state/context.js';
import { chatWords } from '../ticket/work.js';

const SHOWN_LABELS = 3;

export interface CardProps {
  card: Card;
  /** The one card in the board's tab order. */
  tabbable: boolean;
  /** Being carried by the keyboard or dragged by the pointer. */
  lifted: boolean;
  /** Where a dragged card would land: above this one, or below it as the column's last. */
  drop?: 'before' | 'after';
  onKeyDown(event: TargetedKeyboardEvent<HTMLDivElement>, card: Card): void;
  onPointerDown(event: TargetedPointerEvent<HTMLDivElement>, card: Card): void;
}

export function BoardCard({ card, tabbable, lifted, drop, onKeyDown, onPointerDown }: CardProps) {
  const { store, router, ui } = useClara();
  const holder = card.assignee;
  const agent = holder !== undefined && isAgent(holder);
  const blocked = card.status === 'blocked';
  const event = agent ? store.agentLines.value.get(card.id) : undefined;
  const chat = store.chatOn.value.get(card.id);
  const waiting = chat?.state === 'waiting';
  // A blocked card's question says what the agent is waiting on; a live line would repeat it.
  // A chat waiting for the person says so before what it last did.
  const line = blocked
    ? undefined
    : waiting
      ? 'Claude is waiting for you'
      : ((agent ? liveLine(card, event) : undefined) ??
        (chat === undefined ? undefined : chatWords(chat)));
  const pr = knownFor(store.prs.value, card.id, card.pr);

  const slot = ['card-slot'];
  if (agent) slot.push('card-slot-agent', `hue-${hueOf(actorName(holder))}`);
  if (lifted) slot.push('card-slot-lifted');
  if (drop !== undefined) slot.push(`card-slot-drop-${drop}`);

  const labels = card.labels.slice(0, SHOWN_LABELS);
  const more = card.labels.length - labels.length;

  return (
    <li class={slot.join(' ')} data-card={card.id}>
      {/* biome-ignore lint/a11y/useSemanticElements: a card holds a title, chips and a mark; a button cannot hold all of it and still be dragged. */}
      <div
        class={blocked ? 'card card-blocked' : 'card'}
        role="button"
        tabIndex={tabbable ? 0 : -1}
        aria-roledescription="card"
        aria-describedby={`${card.id}-meta`}
        data-card-face={card.id}
        onClick={() => router.openTicket(card.id)}
        onKeyDown={(event) => onKeyDown(event, card)}
        onPointerDown={(event) => onPointerDown(event, card)}
        onFocus={() => {
          ui.focused.value = card.id;
        }}
      >
        <p class="card-title">
          <span class="card-id">{card.id}</span> {card.title}
        </p>
        <div class="card-meta" id={`${card.id}-meta`}>
          <Hidden>{statusLabel(card.status)}. </Hidden>
          {card.criteria.total > 0 ? (
            <span
              class={
                card.criteria.done === card.criteria.total
                  ? 'card-criteria card-criteria-done'
                  : 'card-criteria'
              }
              title="Acceptance criteria met"
            >
              <CheckIcon size={12} />
              {card.criteria.done} of {card.criteria.total}
              <Hidden> criteria met. </Hidden>
            </span>
          ) : null}
          <span class="card-priority" title={priorityLabel(card.priority)}>
            <PriorityIcon priority={card.priority} size={14} />
            <Hidden>{priorityLabel(card.priority)}. </Hidden>
          </span>
          {card.points === undefined ? null : (
            <span class="card-points" title="Points">
              {card.points}
              <Hidden> points. </Hidden>
            </span>
          )}
          {card.model === undefined ? null : (
            <span class="card-model" title="The model a chat on it opens with">
              {card.model}
              <Hidden>. </Hidden>
            </span>
          )}
          {pr === undefined ? null : (
            <span class={`card-pr pr-state ${pullRequestTone(pr)}`} title={pullRequestWords(pr)}>
              #{pr.number}
              <Hidden> pull request: {pullRequestWords(pr)}. </Hidden>
            </span>
          )}
          {labels.map((label) => (
            <Chip key={label}>{label}</Chip>
          ))}
          {more > 0 ? (
            <Chip title={card.labels.slice(SHOWN_LABELS).join(', ')}>+{more}</Chip>
          ) : null}
          <span class="card-meta-end">
            {holder === undefined ? null : (
              <>
                <Mark actor={holder} size="sm" />
                <Hidden>
                  Held by {actorName(holder)}
                  {agent ? ' (agent)' : ''}.
                </Hidden>
              </>
            )}
          </span>
        </div>
        {line === undefined ? null : (
          <p class={waiting ? 'card-live card-live-waiting' : 'card-live'}>
            <span class="card-live-dot" aria-hidden="true" />
            <span class="card-live-text">{line}</span>
            {event === undefined ? null : (
              <span class="card-live-time">
                <Time iso={event.ts} now={store.clock.value} />
              </span>
            )}
          </p>
        )}
      </div>
      {blocked ? <Question card={card} /> : null}
    </li>
  );
}

/** A blocked card's question, and a box to answer it in. */
function Question({ card }: { card: Card }) {
  const clara = useClara();
  const me = clara.store.me.value;
  const question = blockerQuestion(card);
  return (
    <div class="card-question">
      {question === undefined ? (
        <p class="card-question-text">
          Blocked, with no question given. A status note keeps it blocked.
        </p>
      ) : (
        <p class="card-question-text">
          <Hidden>{card.id} asks: </Hidden>
          {question}
        </p>
      )}
      {!canChange(clara) || me === undefined || isAgent(me) ? null : <BlockedReply card={card} />}
    </div>
  );
}
