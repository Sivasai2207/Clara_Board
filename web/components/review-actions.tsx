/**
 * The three things a reviewer does with work in review (SPEC D7, "Review"): approve it, send
 * it back with a note, or turn it down. The ticket panel and the review room share them, so
 * approving reads and lands the same way from either (D-115).
 */
import { useState } from 'preact/hooks';
import type { Card } from '../client/types.js';
import { CheckIcon } from '../icons.js';
import { approveTicket, rejectTicket, requestChanges } from '../state/actions.js';
import { canChange, useClara } from '../state/context.js';
import { organizationProject } from '../state/organization.js';
import { Dialog } from './dialog.js';
import { Reply } from './reply.js';
import { Button } from './ui.js';

export function ReviewActions({ card }: { card: Card }) {
  const clara = useClara();
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const noteId = `${card.id}-reject-note`;

  const reject = async () => {
    if (note.trim() === '' || sending) return;
    setSending(true);
    const taken = await rejectTicket(clara, card, note.trim());
    setSending(false);
    if (taken) {
      setRejecting(false);
      setNote('');
    }
  };

  // Every one of the three changes the ticket, so a board that cannot be changed has none.
  if (!canChange(clara) || (organizationProject() && !organizationProject()?.admin)) return null;
  return (
    <>
      <Reply
        draft={`changes:${card.id}`}
        open="Request changes"
        label={`What to change on ${card.id}`}
        placeholder="What to change; the holder keeps the ticket"
        send="Request changes"
        onSend={(text) => requestChanges(clara, card, text)}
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
        // Turning work down goes last, away from approving it.
        after={
          <Button size="sm" kind="danger" onClick={() => setRejecting(true)}>
            Reject
          </Button>
        }
      />
      <Dialog
        open={rejecting}
        title={`Reject ${card.id}`}
        size="sm"
        onClose={() => setRejecting(false)}
        footer={
          <>
            <Button kind="quiet" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button
              kind="danger-filled"
              type="submit"
              form={`${noteId}-form`}
              disabled={note.trim() === '' || sending}
            >
              Reject ticket
            </Button>
          </>
        }
      >
        <form
          id={`${noteId}-form`}
          class="form"
          onSubmit={(event) => {
            event.preventDefault();
            void reject();
          }}
          onKeyDown={(event) => {
            // The dialog closes itself; the panel behind it stays open.
            if (event.key === 'Escape') event.stopPropagation();
          }}
        >
          <p>
            {card.id} goes back to todo with nobody on it, and the work in review is not merged.
          </p>
          <label class="field-label" for={noteId}>
            Why
          </label>
          <textarea
            id={noteId}
            class="textarea"
            rows={3}
            autoFocus
            value={note}
            placeholder="What was wrong with it; the next person to pick it up reads this"
            onInput={(event) => setNote(event.currentTarget.value)}
          />
        </form>
      </Dialog>
    </>
  );
}
