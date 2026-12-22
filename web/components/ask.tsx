/**
 * What an agent asks leave to do, with Allow and Deny (D8, D-107): the run that asked waits
 * for the answer, so it is the first thing in "needs you" and on the runs view. The words
 * match `clara allow` and `clara deny`. What the agent wants to run is shown as text, never as
 * markup, and only a person may answer.
 */
import { useState } from 'preact/hooks';
import { ASK_MINUTES } from '../../library/model/ask-time.js';
import type { Ask } from '../client/types.js';
import { StatusIcon } from '../icons.js';
import { isAgent } from '../lib/format.js';
import { askWhat } from '../lib/runs.js';
import { answerAsk } from '../state/actions.js';
import { canChange, useClara } from '../state/context.js';
import { Actor, Button, Hidden, Time } from './ui.js';

export function AskItem({ ask, readOnly = false }: { ask: Ask; readOnly?: boolean }) {
  const clara = useClara();
  const { store } = clara;
  const me = store.me.value;
  const card = store.byId.value.get(ask.ticket);
  const [sending, setSending] = useState(false);
  const answer = async (allow: boolean) => {
    if (readOnly || sending) return;
    setSending(true);
    await answerAsk(clara, ask, allow);
    setSending(false);
  };
  const whatId = `ask-${ask.id}`;
  return (
    <li class="need ask">
      <p class="need-by">
        <Actor actor={ask.agent} />
        <span>asks to use {ask.tool}</span>
        <span class="need-when">
          <Time iso={ask.asked} now={store.clock.value} />
        </span>
      </p>
      <p class="need-ticket">
        <StatusIcon status={card?.status ?? 'in_progress'} size={14} />
        <span class="need-id">{ask.ticket}</span>
        {card === undefined ? null : <span class="need-title">{card.title}</span>}
      </p>
      <pre class="ask-what" id={whatId}>
        <Hidden>{ask.tool}: </Hidden>
        {askWhat(ask)}
      </pre>
      {/* On a board that cannot be changed, nobody answers here, so neither is shown. */}
      {readOnly || !canChange(clara) ? null : me === undefined || isAgent(me) ? (
        <p class="need-note">Only a person answers what an agent asks.</p>
      ) : (
        <div class="ask-actions">
          <Button
            size="sm"
            kind="primary"
            disabled={sending}
            aria-describedby={whatId}
            onClick={() => void answer(true)}
          >
            Allow
          </Button>
          <Button
            size="sm"
            kind="secondary"
            disabled={sending}
            aria-describedby={whatId}
            onClick={() => void answer(false)}
          >
            Deny
          </Button>
          <span class="need-note">Unanswered, it is denied after {ASK_MINUTES} minutes.</span>
        </div>
      )}
    </li>
  );
}
