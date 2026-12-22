/**
 * One button that opens one text box: how a person answers a blocker, sends work back with a
 * note, or replies to a mention (SPEC D7, "answering takes one click and one text box"). What
 * is typed is kept by key in `ui.drafts`, so it outlives the card moving, the view changing or
 * the box closing by accident; the board and the "needs you" view share a ticket's answer.
 */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Card } from '../client/types.js';
import { afterSend } from '../lib/sent.js';
import { answerTicket, commentOn } from '../state/actions.js';
import { useClara } from '../state/context.js';
import { Button } from './ui.js';

export interface ReplyProps {
  /** Where the draft is kept, as `answer:CLA-1`. */
  draft: string;
  /** The button that opens the box, as "Answer". */
  open: string;
  /** The box's name for assistive technology, as "Answer CLA-1". */
  label: string;
  placeholder: string;
  /** The button that sends, as "Send". */
  send?: string;
  /** Sends the text; true when it was taken, which empties and closes the box. */
  onSend: (text: string) => Promise<boolean>;
  /** Shown beside the opening button while the box is closed, as an Approve button. */
  beside?: ComponentChildren;
  /** Shown after the opening button while the box is closed, as a link to read more first. */
  after?: ComponentChildren;
  class?: string;
}

export function Reply(props: ReplyProps) {
  const { ui } = useClara();
  const kept = ui.drafts.get(props.draft);
  const [open, setOpen] = useState(kept !== undefined);
  const [text, setText] = useState(kept ?? '');
  const [sending, setSending] = useState(false);
  // What the box holds now, for a send that finishes after more was typed.
  const latest = useRef(text);
  const box = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // Which to focus once the box opens or closes: the box, or the button that opened it.
  const focusNext = useRef<'box' | 'opener' | undefined>(undefined);
  const id = `reply-${props.draft.replace(/[^\w-]/g, '-')}`;

  // Focus moves in the same commit as the box appears, before the browser hands over the next
  // key, so nothing typed straight after the click is lost to the page.
  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = undefined;
    if (open && next === 'box') box.current?.focus();
    if (!open && next === 'opener') opener.current?.focus();
  }, [open]);

  /** Empties and closes the box; put back where it was opened from, unless it was sent. */
  const close = (sent = false) => {
    ui.drafts.delete(props.draft);
    latest.current = '';
    setText('');
    if (!sent) focusNext.current = 'opener';
    setOpen(false);
  };

  const send = async () => {
    const typed = text;
    const value = typed.trim();
    if (value === '' || sending) return;
    setSending(true);
    const taken = await props.onSend(value);
    setSending(false);
    if (!taken) return;
    // Words typed while it sent stay in the box, which stays open for them.
    const rest = afterSend(latest.current, typed);
    if (rest === '') close(true);
    else {
      latest.current = rest;
      setText(rest);
      ui.drafts.set(props.draft, rest);
    }
  };

  if (!open) {
    return (
      <div class={props.class === undefined ? 'reply-row' : `reply-row ${props.class}`}>
        {props.beside}
        <Button
          ref={opener}
          size="sm"
          onClick={() => {
            focusNext.current = 'box';
            setOpen(true);
          }}
        >
          {props.open}
        </Button>
        {props.after}
      </div>
    );
  }

  return (
    <form
      class={props.class === undefined ? 'reply' : `reply ${props.class}`}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label class="visually-hidden" for={id}>
        {props.label}
      </label>
      <textarea
        ref={box}
        id={id}
        class="reply-box"
        rows={3}
        value={text}
        placeholder={props.placeholder}
        onInput={(event) => {
          const value = event.currentTarget.value;
          latest.current = value;
          setText(value);
          ui.drafts.set(props.draft, value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          } else if (event.key === 'Escape' && text.trim() === '') {
            // Escape closes an empty box; one with words in it stays, so a stray key
            // loses nothing. Cancel closes either.
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      />
      <div class="reply-actions">
        <Button size="sm" kind="quiet" onClick={() => close()}>
          Cancel
        </Button>
        <Button size="sm" kind="primary" type="submit" disabled={text.trim() === '' || sending}>
          {props.send ?? 'Send'}
        </Button>
      </div>
    </form>
  );
}

/** A manually blocked ticket has no question to answer; its note must not resume work. */
export function blockerQuestion(card: Card): string | undefined {
  return card.blocked_question?.trim() || card.blocked_reason?.trim() || undefined;
}

export function BlockedReply({ card }: { card: Card }) {
  const clara = useClara();
  const answers = blockerQuestion(card) !== undefined;
  const draft = `${answers ? 'answer' : 'status-note'}:${card.id}`;
  return (
    <Reply
      key={draft}
      draft={draft}
      open={answers ? 'Answer and resume work' : 'Add status note'}
      label={`${answers ? 'Answer' : 'Status note'} ${card.id}`}
      placeholder={
        answers
          ? 'Your answer; the ticket goes back to work with it'
          : 'Notes do not change status.'
      }
      send={answers ? 'Send and resume work' : 'Save note'}
      onSend={(text) => (answers ? answerTicket(clara, card, text) : commentOn(clara, card, text))}
    />
  );
}
