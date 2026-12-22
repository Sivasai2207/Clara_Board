/**
 * Adding a ticket (`c`). The few fields a ticket starts with; everything else is set later
 * from the ticket itself. A refusal stays in the form beside what was typed.
 */

import { useEffect, useState } from 'preact/hooks';
import { Dialog } from '../components/dialog.js';
import { DurationSelect, validDuration } from '../components/duration-select.js';
import { Button, Field } from '../components/ui.js';
import { assigneeName, PRIORITIES, priorityLabel, statusLabel } from '../lib/format.js';
import { typedCriteria } from '../lib/ticket-text.js';
import { useClara } from '../state/context.js';
import { organizationProject } from '../state/organization.js';
import { isRefusal } from '../state/store.js';
import type { NewTicket } from '../state/ui.js';
import { type TemplateChoice, TemplateField } from './template-field.js';

const TYPES = ['task', 'story', 'bug', 'chore', 'spike', 'epic'] as const;
const TYPE_LABELS: Record<(typeof TYPES)[number], string> = {
  task: 'Task',
  story: 'Story',
  bug: 'Bug',
  chore: 'Chore',
  spike: 'Spike',
  epic: 'Epic',
};

function Form({ start, onDone }: { start: NewTicket; onDone(): void }) {
  const clara = useClara();
  const { store, router } = clara;
  const [title, setTitle] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]>('task');
  const [priority, setPriority] = useState('p2');
  const [status, setStatus] = useState<'todo' | 'backlog'>(start.status ?? 'todo');
  const [epic, setEpic] = useState('');
  const [assignee, setAssignee] = useState('');
  const unavailable = !!assignee && !store.board.value?.config.people.includes(assignee);
  const [estimate, setEstimate] = useState<number>();
  const [description, setDescription] = useState('');
  const [criteria, setCriteria] = useState('');
  const [error, setError] = useState<{ message: string; hint: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<TemplateChoice[]>([]);
  const [template, setTemplate] = useState<string | undefined>();

  // The board's ticket templates, if it has any. The field is shown only then, and a board
  // whose templates cannot be read is simply offered none.
  useEffect(() => {
    let live = true;
    void store.read<{ templates: TemplateChoice[] }>('template.list').then((answer) => {
      if (live && !isRefusal(answer)) setTemplates(answer.templates);
    });
    return () => {
      live = false;
    };
  }, [store]);

  const submit = async (event: Event) => {
    event.preventDefault();
    if (title.trim() === '') {
      setError({ message: 'A ticket needs a title.', hint: 'Say what is to be done in a line.' });
      return;
    }
    if (organizationProject() && unavailable) {
      setError({
        message: 'This person is no longer available to assign.',
        hint: 'Choose another person or Nobody.',
      });
      return;
    }
    if (estimate !== undefined && !validDuration(estimate, 1000000)) {
      setError({ message: 'Invalid time estimate.', hint: 'Choose at least one minute.' });
      return;
    }
    setBusy(true);
    const answer = await store.act<{ ticket: { id: string } }>(
      'ticket.create',
      {
        title: title.trim(),
        type,
        priority,
        status,
        description,
        ...(estimate !== undefined ? { estimate_minutes: estimate } : {}),
        ...(type !== 'epic' && epic ? { epic } : {}),
        criteria: typedCriteria(criteria),
        ...(organizationProject() && assignee ? { assignee } : {}),
        ...(start.sprint === undefined ? {} : { sprint: start.sprint }),
        ...(template === undefined ? {} : { template }),
      },
      { quiet: true },
    );
    setBusy(false);
    if (isRefusal(answer)) {
      setError({ message: answer.message, hint: answer.hint });
      return;
    }
    const id = answer.value.ticket.id;
    onDone();
    router.openTicket(id);
    store.notify({
      tone: 'info',
      message: `Added ${id}.`,
      action: { label: 'Open', run: () => router.openTicket(id) },
    });
  };

  return (
    <form class="form" id="new-ticket-form" onSubmit={submit} noValidate>
      <Field
        id="new-title"
        label="Title"
        {...(error === undefined ? {} : { error: `${error.message} ${error.hint}` })}
      >
        <input
          id="new-title"
          class="input input-lg"
          type="text"
          // biome-ignore lint/a11y/noAutofocus: this form is the body of a modal dialog, which opens on its first field (WAI-ARIA dialog pattern), so `c` and then typing writes a ticket.
          autoFocus
          value={title}
          maxLength={200}
          autoComplete="off"
          required
          aria-describedby={error === undefined ? undefined : 'new-title-hint'}
          aria-invalid={error === undefined ? undefined : true}
          placeholder="What is to be done"
          onInput={(event) => {
            setTitle(event.currentTarget.value);
            setError(undefined);
          }}
        />
      </Field>
      {templates.length === 0 ? null : (
        <TemplateField
          templates={templates}
          value={template}
          onPick={(picked) => {
            setTemplate(picked.template);
            if (picked.type !== undefined) setType(picked.type as (typeof TYPES)[number]);
            if (picked.priority !== undefined) setPriority(picked.priority);
          }}
        />
      )}
      <div class="form-row">
        <Field id="new-type" label="Type">
          <select
            id="new-type"
            class="select"
            value={type}
            onChange={(event) => setType(event.currentTarget.value as (typeof TYPES)[number])}
          >
            {TYPES.map((value) => (
              <option key={value} value={value}>
                {TYPE_LABELS[value]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="new-priority" label="Priority">
          <select
            id="new-priority"
            class="select"
            value={priority}
            onChange={(event) => setPriority(event.currentTarget.value)}
          >
            {PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {priorityLabel(value)}
              </option>
            ))}
          </select>
        </Field>
        <Field id="new-status" label="Starts in">
          <select
            id="new-status"
            class="select"
            value={status}
            onChange={(event) => setStatus(event.currentTarget.value as 'todo' | 'backlog')}
          >
            <option value="todo">{statusLabel('todo')}</option>
            <option value="backlog">{statusLabel('backlog')}</option>
          </select>
        </Field>
      </div>
      {type !== 'epic' && (
        <Field id="new-epic" label="Epic">
          <select
            id="new-epic"
            class="select"
            value={epic}
            onChange={(e) => setEpic(e.currentTarget.value)}
          >
            <option value="">None</option>
            {store.board.value?.tickets
              .filter((t) => t.type === 'epic')
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.title}
                </option>
              ))}
          </select>
        </Field>
      )}
      {organizationProject() && (
        <Field id="new-assignee" label="Assignee">
          <select
            id="new-assignee"
            class="select"
            value={unavailable ? 'unavailable' : assignee}
            onChange={(e) => setAssignee(e.currentTarget.value)}
          >
            {unavailable && (
              <option value="unavailable" disabled>
                Previous selection is unavailable
              </option>
            )}
            <option value="">Nobody</option>
            {store.board.value?.config.people.map((id) => (
              <option key={id} value={id}>
                {assigneeName(store.board.value, id)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field id="new-estimate-hours" label="Time estimate" hint="Optional">
        <DurationSelect
          id="new-estimate"
          label="Time estimate"
          value={estimate}
          onChange={setEstimate}
          max={1000000}
          optional
        />
      </Field>
      <Field id="new-description" label="Description" hint="Markdown. Optional.">
        <textarea
          id="new-description"
          class="textarea"
          rows={4}
          value={description}
          aria-describedby="new-description-hint"
          onInput={(event) => setDescription(event.currentTarget.value)}
        />
      </Field>
      <Field
        id="new-criteria"
        label="Acceptance criteria"
        hint="One per line. An agent ticks each one as it goes."
      >
        <textarea
          id="new-criteria"
          class="textarea"
          rows={3}
          value={criteria}
          aria-describedby="new-criteria-hint"
          onInput={(event) => setCriteria(event.currentTarget.value)}
        />
      </Field>
      <footer class="dialog-footer form-footer">
        <Button kind="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button
          kind="primary"
          type="submit"
          disabled={busy || (estimate !== undefined && !validDuration(estimate, 1000000))}
        >
          {busy ? 'Adding…' : 'Add ticket'}
        </Button>
      </footer>
    </form>
  );
}

export function NewTicketDialog() {
  const { ui } = useClara();
  const start = ui.creating.value;
  const close = () => {
    ui.creating.value = undefined;
  };
  return (
    <Dialog open={start !== undefined} title="New ticket" size="md" onClose={close}>
      {start === undefined ? null : <Form start={start} onDone={close} />}
    </Dialog>
  );
}
