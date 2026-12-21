/**
 * The ticket (SPEC D7; docs/DESIGN.md, "The ticket"): a panel on the right, 560 wide, over the
 * view it was opened from, so the board stays in sight; the whole screen below 1024 pixels.
 * Its address is its own (`#/ticket/CLA-12`).
 *
 * The fields come from the board the page already holds, so they show at once and move with
 * every change; the text, what the ticket waits on and its timeline are read when it opens
 * and again whenever it changes. Nothing typed here is lost to an update: a field being typed
 * in keeps its words, the description's editor keeps its draft through a closed panel, and a
 * save over someone else's newer text is refused rather than taking it away.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isRaw } from '../../../library/format/body.js';
import type { Card, Event, TicketDetail } from '../../client/types.js';
import { loadMarkdown, Markdown, setTask } from '../../components/markdown.js';
import { Reply } from '../../components/reply.js';
import { ReviewActions } from '../../components/review-actions.js';
import { Button, EmptyState, Hidden, Skeleton, Time } from '../../components/ui.js';
import { AlertIcon, CloseIcon, StatusIcon } from '../../icons.js';
import { actorName, criteriaMet, isAgent, shortDate, statusLabel } from '../../lib/format.js';
import { criteriaOf, splitHandoff, splitOriginal } from '../../lib/ticket-text.js';
import { answerTicket, archiveTicket, saveBody, updateTicket } from '../../state/actions.js';
import { canChange, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { isRefusal } from '../../state/store.js';
import { useReading } from '../reading.js';
import { CodeLinks, hasCode } from './code.js';
import { Fields } from './fields.js';
import { Links } from './links.js';
import { allowDrop, attachImages } from './paste.js';
import { CommentBox, TIMELINE_LIMIT, Timeline } from './timeline.js';
import { openInTerminal, Work } from './work.js';

/** A ticket's fields, from its card on the board or, archived, from the ticket itself. */
export type Front = Card | TicketDetail['ticket'];

/** The newest event this page has seen on a ticket: a comment changes no field, but this. */
function newestOn(events: readonly Event[], id: string): string {
  return events.find((event) => event.ticket === id)?.id ?? '';
}

function Title({ front, live }: { front: Front; live: boolean }) {
  const clara = useClara();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(front.title);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef(false);

  // The heading takes the focus when a ticket opens, so a reader starts at its name.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [front.id]);
  useLayoutEffect(() => {
    if (editing) input.current?.select();
    else if (back.current) heading.current?.focus();
    back.current = false;
  }, [editing]);

  const stop = () => {
    back.current = true;
    setEditing(false);
  };
  const save = async () => {
    const value = text.trim();
    if (value === '' || value === front.title) return stop();
    const saved = await updateTicket(
      clara,
      front.id,
      { title: value },
      { title: value },
      `Renamed ${front.id}.`,
    );
    if (saved) stop();
  };

  if (editing) {
    return (
      <form
        class="panel-title-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label class="visually-hidden" for={`${front.id}-title`}>
          Title of {front.id}
        </label>
        <input
          ref={input}
          id={`${front.id}-title`}
          class="input input-lg panel-title-input"
          value={text}
          maxLength={200}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              stop();
            }
          }}
        />
        <div class="panel-title-actions">
          <Button size="sm" kind="quiet" onClick={stop}>
            Cancel
          </Button>
          <Button size="sm" kind="primary" type="submit" disabled={text.trim() === ''}>
            Save title
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div class="panel-title-row">
      <h2 ref={heading} id="panel-title" class="panel-title" tabIndex={-1}>
        <Hidden>{front.id}: </Hidden>
        {front.title}
      </h2>
      {live ? (
        <Button
          size="sm"
          kind="quiet"
          class="panel-title-edit"
          aria-label={`Rename ${front.id}`}
          onClick={() => {
            setText(front.title);
            setEditing(true);
          }}
        >
          Rename
        </Button>
      ) : null}
    </div>
  );
}

/** The question a blocked ticket waits on, answered here. */
function Question({ card }: { card: Card }) {
  const clara = useClara();
  const me = clara.store.me.value;
  const question = card.blocked_question ?? card.blocked_reason;
  return (
    <section class="panel-callout" aria-labelledby={`${card.id}-question`}>
      <h3 class="panel-callout-title" id={`${card.id}-question`}>
        <AlertIcon size={14} />
        {card.assignee === undefined ? 'Blocked' : `${actorName(card.assignee)} asks`}
      </h3>
      {question === undefined ? (
        <p class="panel-none">Blocked, with no question given.</p>
      ) : (
        <Markdown text={question} class="panel-callout-text" />
      )}
      {!canChange(clara) ? null : me === undefined || isAgent(me) ? (
        <p class="panel-none">Only a person answers a question.</p>
      ) : (
        <Reply
          draft={`answer:${card.id}`}
          open="Answer"
          label={`Answer ${card.id}`}
          placeholder="Your answer; the ticket goes back to work with it"
          onSend={(answer) => answerTicket(clara, card, answer)}
        />
      )}
    </section>
  );
}

/** Work in review: approve it, send it back with a note, or turn it down. */
function Review({ card }: { card: Card }) {
  const clara = useClara();
  const me = clara.store.me.value;
  const own = me !== undefined && card.assignee === me;
  const { done, total } = card.criteria;
  return (
    <section class="panel-callout panel-callout-review" aria-labelledby={`${card.id}-review`}>
      <h3 class="panel-callout-title" id={`${card.id}-review`}>
        <StatusIcon status="in_review" size={14} />
        Waiting for review
      </h3>
      <p class="panel-callout-text">
        {criteriaMet(done, total)}
        {own ? ' This is your own work: approving it is recorded as a self-approval.' : null}
      </p>
      <ReviewActions card={card} />
    </section>
  );
}

/**
 * The description: Markdown with task boxes that tick in place, and an editor that keeps its
 * draft in `ui.drafts` with the text it started from, so saving over a newer text is refused.
 */
import { TicketWorklogs } from '../time/common.js';

function Description({
  front,
  body,
  live,
  onBody,
}: {
  front: Front;
  body: string | undefined;
  live: boolean;
  /** The text as this page has just saved it, shown until the board catches up; or none. */
  onBody(body: string | undefined): void;
}) {
  const clara = useClara();
  const { drafts } = clara.ui;
  const draftKey = `body:${front.id}`;
  const baseKey = `body-base:${front.id}`;
  const [editing, setEditing] = useState(drafts.has(draftKey));
  const [text, setText] = useState(drafts.get(draftKey) ?? '');
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'box' | 'opener' | undefined>(undefined);
  const id = `${front.id}-description`;

  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = undefined;
    if (editing && next === 'box') box.current?.focus();
    if (!editing && next === 'opener') opener.current?.focus();
  }, [editing]);

  const keep = (value: string) => {
    setText(value);
    drafts.set(draftKey, value);
  };
  const open = () => {
    if (body === undefined) return;
    drafts.set(draftKey, body);
    drafts.set(baseKey, body);
    setText(body);
    setStale(false);
    focusNext.current = 'box';
    setEditing(true);
  };
  const close = () => {
    drafts.delete(draftKey);
    drafts.delete(baseKey);
    setStale(false);
    focusNext.current = 'opener';
    setEditing(false);
  };
  const save = async () => {
    const base = drafts.get(baseKey) ?? body;
    if (base === undefined || saving) return;
    if (text === base) return close();
    setSaving(true);
    const saved = await saveBody(clara, front.id, text, base, { criteria: criteriaOf(text) });
    setSaving(false);
    if (saved === true) {
      onBody(text);
      close();
      return;
    }
    if (saved.code === 'STALE_EDIT') setStale(true);
    else clara.store.notify({ tone: 'error', message: saved.message, hint: saved.hint });
  };

  const toggle = async (offset: number, done: boolean): Promise<boolean> => {
    if (body === undefined) return false;
    const next = setTask(body, offset, done);
    if (next === undefined) return false;
    onBody(next);
    const saved = await saveBody(clara, front.id, next, body, { criteria: criteriaOf(next) });
    if (saved === true) return true;
    onBody(undefined);
    clara.store.notify({ tone: 'error', message: saved.message, hint: saved.hint });
    return false;
  };

  // Written by hand and never refined: the mark says so, and an agent can refine it (D-160).
  const raw =
    body !== undefined &&
    isRaw({ type: front.type, status: front.status, body, refined: front.refined });
  const head = (
    <div class="panel-section-head">
      <h3 class="panel-section-title" id={`${id}-title`}>
        Description
        {raw ? (
          <span class="panel-raw" title="Written by hand, with no acceptance criteria yet">
            Not refined yet
          </span>
        ) : null}
      </h3>
      {live && !editing && body !== undefined ? (
        <div class="panel-section-actions">
          {raw ? (
            <Button
              size="sm"
              kind="quiet"
              onClick={() => void openInTerminal(clara, { id: front.id, refine: true })}
            >
              Refine with Claude
            </Button>
          ) : null}
          <Button ref={opener} size="sm" kind="quiet" onClick={open}>
            {body.trim() === '' ? 'Write' : 'Edit'}
          </Button>
        </div>
      ) : null}
    </div>
  );

  if (editing) {
    return (
      <section class="panel-section" aria-labelledby={`${id}-title`}>
        {head}
        <form
          class="editor"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label class="visually-hidden" for={id}>
            Description of {front.id}, in Markdown
          </label>
          <textarea
            ref={box}
            id={id}
            class="textarea editor-box"
            rows={14}
            value={text}
            spellcheck
            onInput={(event) => keep(event.currentTarget.value)}
            onPaste={(event) => attachImages(event, clara, front.id, keep)}
            onDrop={(event) => attachImages(event, clara, front.id, keep)}
            onDragOver={allowDrop}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              } else if (event.key === 'Escape' && text === drafts.get(baseKey)) {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          />
          {stale ? (
            <p class="field-message" role="alert">
              Someone changed this text while you were editing it. Your words are still here. Save
              again to put yours in place of theirs, or cancel to keep theirs.
            </p>
          ) : null}
          <div class="editor-actions">
            <span class="comment-hint">
              Markdown. Task boxes are written - [ ]; paste an image to attach it.
            </span>
            <Button size="sm" kind="quiet" onClick={close}>
              Cancel
            </Button>
            <Button
              size="sm"
              kind="primary"
              type="submit"
              disabled={saving}
              onClick={() => {
                // Saving again after a refusal starts from the text as it is now.
                if (stale && body !== undefined) drafts.set(baseKey, body);
              }}
            >
              {stale ? 'Save mine' : 'Save'}
            </Button>
          </div>
        </form>
      </section>
    );
  }

  const handoff = body === undefined ? undefined : splitHandoff(body);
  const kept = handoff === undefined ? undefined : splitOriginal(handoff.rest);
  const parts =
    handoff === undefined || kept === undefined
      ? undefined
      : {
          handoff: handoff.handoff,
          rest: kept.rest,
          original: kept.original,
          whole: (offset: number) => handoff.whole(kept.whole(offset)),
        };
  return (
    <>
      {parts?.handoff === undefined ? null : (
        <section class="panel-section panel-handoff" aria-labelledby={`${id}-handoff`}>
          <h3 class="panel-section-title" id={`${id}-handoff`}>
            Handoff
          </h3>
          <Markdown text={parts.handoff} />
        </section>
      )}
      <section class="panel-section" aria-labelledby={`${id}-title`}>
        {head}
        {parts === undefined ? (
          <div class="prose" aria-busy="true">
            <Skeleton />
          </div>
        ) : parts.rest.trim() === '' ? (
          <p class="panel-none">No description.</p>
        ) : (
          <Markdown
            text={parts.rest}
            {...(live
              ? {
                  onToggle: (offset: number, done: boolean) => toggle(parts.whole(offset), done),
                }
              : {})}
          />
        )}
        {parts?.original === undefined ? null : (
          <details class="panel-original">
            <summary>Original, as first written</summary>
            <Markdown text={parts.original} />
          </details>
        )}
      </section>
    </>
  );
}

/** Puts the focus back where the ticket was opened from when the panel closes. */
function useFocusReturn(panel: { current: HTMLElement | null }, id: string) {
  const current = useRef(id);
  current.current = id;
  useEffect(() => {
    const from = document.activeElement;
    // Held here: by the time the panel is taken away, its ref is already empty.
    const element = panel.current;
    return () => {
      const active = document.activeElement;
      const inside = active === null || active === document.body || element?.contains(active);
      if (inside !== true) return;
      const face = document.querySelector(`[data-card-face="${current.current}"]`);
      if (face instanceof HTMLElement) face.focus();
      else if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, [panel]);
}

export function TicketPanel({ id }: { id: string }) {
  const clara = useClara();
  const { store, router } = clara;
  const panel = useRef<HTMLElement>(null);
  const card = store.byId.value.get(id);
  const key = `${card?.updated ?? ''}|${newestOn(store.events.value, id)}`;
  const reading = useReading<TicketDetail>(clara, id, 'ticket.get', { id }, key);
  const timeline = useReading<{ events: Event[]; more: boolean }>(
    clara,
    id,
    'activity.list',
    { ticket: id, limit: TIMELINE_LIMIT },
    key,
  );
  // The text as this page last saved it, until the board's own reading has it too.
  const [saved, setSaved] = useState<{ id: string; body: string } | undefined>();

  useFocusReturn(panel, id);
  useEffect(() => {
    void loadMarkdown();
  }, []);

  const detail = reading === undefined || isRefusal(reading) ? undefined : reading;
  const read = detail?.ticket.body;
  useEffect(() => {
    if (saved !== undefined && (saved.id !== id || saved.body === read)) setSaved(undefined);
  }, [saved, id, read]);

  const close = (
    <Button
      kind="quiet"
      size="sm"
      icon={<CloseIcon />}
      aria-label="Close the ticket"
      title="Close (Esc)"
      onClick={() => router.closeTicket()}
    />
  );

  const front: Front | undefined = card ?? detail?.ticket;
  if (front === undefined) {
    const missing = reading !== undefined && isRefusal(reading);
    return (
      <aside ref={panel} class="panel" aria-label={`Ticket ${id}`} aria-busy={!missing}>
        <header class="panel-bar">
          <span class="panel-id">{id}</span>
          {close}
        </header>
        {missing ? (
          <div class="panel-body">
            <EmptyState
              title={reading.code === 'NOT_FOUND' ? `There is no ticket ${id}.` : reading.message}
              action={
                <Button onClick={() => router.closeTicket()} autoFocus>
                  Close
                </Button>
              }
            >
              {reading.code === 'NOT_FOUND' ? 'It may have been renumbered.' : reading.hint}
            </EmptyState>
          </div>
        ) : null}
      </aside>
    );
  }

  const live = card !== undefined;
  // A ticket can be edited only while it is on a board that can be changed.
  const editable = live && canChange(clara);
  const body = saved?.id === id ? saved.body : read;
  const timelineValue = timeline === undefined || isRefusal(timeline) ? undefined : timeline;
  const events = timelineValue?.events.slice().reverse();

  return (
    <aside ref={panel} class="panel" aria-labelledby="panel-title">
      <header class="panel-bar">
        <span class="panel-id">
          <StatusIcon status={front.status} size={14} />
          <span>{front.id}</span>
          <Hidden>, {statusLabel(front.status)}</Hidden>
        </span>
        <span class="panel-dates">
          Created {shortDate(front.created)} · updated{' '}
          <Time iso={front.updated} now={store.clock.value} />
        </span>
        {close}
      </header>
      <div class="panel-body">
        <Title front={front} live={editable} />
        {live ? null : (
          <div class="panel-note">
            <p>
              {detail?.archived === true
                ? 'This ticket is archived. It keeps its history and can come back to the board.'
                : 'This ticket is not on the board.'}
            </p>
            {detail?.archived === true &&
            canChange(clara) &&
            (!organizationProject() || organizationProject()?.admin) ? (
              <Button size="sm" onClick={() => void archiveTicket(clara, front.id, false)}>
                Restore
              </Button>
            ) : null}
          </div>
        )}
        {card?.status === 'blocked' ? <Question card={card} /> : null}
        {card?.status === 'in_review' ? <Review card={card} /> : null}
        {editable ? <Work key={front.id} front={front} /> : null}
        <Fields front={front} live={live} />
        <Description
          key={front.id}
          front={front}
          body={body}
          live={editable}
          onBody={(next) => setSaved(next === undefined ? undefined : { id, body: next })}
        />
        <TicketWorklogs id={id} />
        <section class="panel-section" aria-labelledby={`${id}-links`}>
          <h3 class="panel-section-title" id={`${id}-links`}>
            Dependencies
          </h3>
          <Links front={front} detail={detail} live={editable} />
        </section>
        {hasCode(detail?.code) ? (
          <section class="panel-section" aria-labelledby={`${id}-code`}>
            <h3 class="panel-section-title" id={`${id}-code`}>
              Code
            </h3>
            <CodeLinks id={front.id} code={detail.code} />
          </section>
        ) : null}
        <section class="panel-section" aria-labelledby={`${id}-activity`}>
          <h3 class="panel-section-title" id={`${id}-activity`}>
            Activity
          </h3>
          <Timeline events={events} more={timelineValue?.more === true} />
          {card === undefined || !editable ? null : <CommentBox key={card.id} card={card} />}
        </section>
        {editable && (!organizationProject() || organizationProject()?.admin) ? (
          <footer class="panel-footer">
            <Button
              size="sm"
              kind="quiet"
              onClick={async () => {
                if (await archiveTicket(clara, front.id, true)) router.closeTicket();
              }}
            >
              Archive ticket
            </Button>
          </footer>
        ) : null}
      </div>
    </aside>
  );
}
