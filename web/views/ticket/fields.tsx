/**
 * A ticket's fields in the panel, each changed where it is shown: status, holder and priority
 * through the same pickers as `s`, `a` and `p`; the rest in place. Every change shows on the
 * card at once and comes with an undo. An archived ticket's fields only show, and on a board
 * that cannot be changed every field is plain text.
 */
import { type ComponentChildren, Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { TICKET_TYPES } from '../../../library/model/types.js';
import { hm } from '../../../library/time/model.js';
import type { Card } from '../../client/types.js';
import { DurationSelect, validDuration } from '../../components/duration-select.js';
import { PullRequest } from '../../components/pull-request.js';
import { Button, Chip, Hidden, Mark } from '../../components/ui.js';
import { CloseIcon, PriorityIcon, StatusIcon } from '../../icons.js';
import { actorName, isAgent, priorityLabel, shortDate, statusLabel } from '../../lib/format.js';
import { openPicker, type PickerKind, takeWhy, updateTicket } from '../../state/actions.js';
import { type Clara, canChange, useClara } from '../../state/context.js';
import { TicketTimeValues } from '../time/common.js';
import { InlineInput, InlineSelect } from './inline.js';
import type { Front } from './panel.js';

/** A row: the field's name, then its value or the control that changes it. */
function Row({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ComponentChildren;
}) {
  return (
    <div class="prop">
      {htmlFor === undefined ? (
        <span class="prop-label">{label}</span>
      ) : (
        <label class="prop-label" for={htmlFor}>
          {label}
        </label>
      )}
      <div class="prop-value">{children}</div>
    </div>
  );
}

/** A field changed through a picker: the value as a button, with the key that opens it. */
function PickerButton({
  kind,
  id,
  name,
  shortcut,
  children,
  value,
}: {
  kind: PickerKind;
  id: string;
  name: string;
  shortcut: string;
  value: string;
  children: ComponentChildren;
}) {
  const clara = useClara();
  return (
    <button
      type="button"
      class="prop-button"
      aria-label={`${name}: ${value}. Change`}
      title={`Change ${name.toLowerCase()} (${shortcut})`}
      onClick={() => openPicker(clara, kind, id)}
    >
      {children}
    </button>
  );
}

const NONE = '';

/** A field cleared by an empty value: `null` to the board, gone from the card. */
function clearable(value: string): string | null {
  return value === NONE ? null : value;
}

function saveField(
  clara: Clara,
  front: Front,
  field: string,
  value: string | number | null,
  said: string,
): Promise<boolean> {
  const shown = { [field]: value ?? undefined } as Partial<Card>;
  // A reason typed on the page goes with a change of plan: the sprint, the points.
  const why = field === 'sprint' || field === 'points' ? takeWhy(clara, front.id) : {};
  return updateTicket(clara, front.id, { [field]: value, ...why }, shown, said);
}

/** Edit the two parts as one duration, with one atomic ticket update on Save. */
function EstimateField({ front, live }: { front: Front; live: boolean }) {
  const clara = useClara();
  const [draft, setDraft] = useState(front.estimate_minutes);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState(0);
  useEffect(() => {
    if (!dirty) setDraft(front.estimate_minutes);
  }, [front.estimate_minutes, dirty]);
  if (!live)
    return (
      <Value text={front.estimate_minutes === undefined ? undefined : hm(front.estimate_minutes)} />
    );
  const focusHours = () =>
    requestAnimationFrame(() =>
      document.getElementById(`${front.id}-estimate_minutes-hours`)?.focus(),
    );
  const cancel = () => {
    setDraft(front.estimate_minutes);
    setDirty(false);
    setReset((n) => n + 1);
    focusHours();
  };
  async function save() {
    if (busy || !dirty || (draft !== undefined && !validDuration(draft, 1000000))) return;
    setBusy(true);
    const saved = await saveField(
      clara,
      front,
      'estimate_minutes',
      draft ?? null,
      'Time estimate updated.',
    );
    setBusy(false);
    if (saved) {
      setDirty(false);
      focusHours();
    }
  }
  return (
    <div class="duration-inline">
      <DurationSelect
        key={reset}
        id={`${front.id}-estimate_minutes`}
        label="Time estimate"
        value={draft}
        onChange={(value) => {
          setDraft(value);
          setDirty(!Object.is(value, front.estimate_minutes));
        }}
        max={1000000}
        optional
        disabled={busy}
      />
      {dirty && (
        <div class="duration-actions">
          <Button
            size="sm"
            kind="primary"
            disabled={busy || (draft !== undefined && !validDuration(draft, 1000000))}
            onClick={() => void save()}
          >
            Save estimate
          </Button>
          <Button size="sm" disabled={busy} onClick={cancel}>
            Cancel estimate
          </Button>
        </div>
      )}
    </div>
  );
}

function Labels({ front, live, known }: { front: Front; live: boolean; known: readonly string[] }) {
  const clara = useClara();
  const listId = `${front.id}-labels-known`;
  return (
    <div class="prop-labels">
      {front.labels.map((label) => (
        <span class="prop-label-chip" key={label}>
          <Chip>{label}</Chip>
          {live ? (
            <button
              type="button"
              class="prop-chip-remove"
              aria-label={`Remove the label ${label}`}
              onClick={() =>
                void updateTicket(
                  clara,
                  front.id,
                  { remove_labels: [label] },
                  { labels: front.labels.filter((other) => other !== label) },
                  `Took ${label} off ${front.id}.`,
                )
              }
            >
              <CloseIcon size={12} />
            </button>
          ) : null}
        </span>
      ))}
      {live ? (
        <>
          <InlineInput
            id={`${front.id}-label-add`}
            value=""
            class="prop-label-add"
            list={listId}
            clearOnSave
            label={`Add a label to ${front.id}`}
            placeholder={front.labels.length === 0 ? 'Add a label' : 'Add'}
            onSave={async (label) => {
              if (label === '' || front.labels.includes(label)) return true;
              return updateTicket(
                clara,
                front.id,
                { add_labels: [label] },
                { labels: [...front.labels, label] },
                `Labelled ${front.id} ${label}.`,
              );
            }}
          />
          <datalist id={listId}>
            {known
              .filter((label) => !front.labels.includes(label))
              .map((label) => (
                <option key={label} value={label} />
              ))}
          </datalist>
        </>
      ) : front.labels.length === 0 ? (
        <span class="prop-none">None</span>
      ) : null}
    </div>
  );
}

/** A value as text, cut short rather than widening the row; or "None". */
function Value({ text }: { text: string | undefined }) {
  if (text === undefined || text === '') return <span class="prop-none">None</span>;
  return (
    <span class="prop-static">
      <span class="prop-text">{text}</span>
    </span>
  );
}

const typeWord = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);

/**
 * The fields on a board that cannot be changed: the same rows, each value as text, so none
 * looks like a control that would change it.
 */
function ReadFields({ front }: { front: Front }) {
  const { store } = useClara();
  const board = store.board.value;
  const holder = front.assignee;
  const sprint = board?.sprints.find((one) => one.id === front.sprint);
  const epic = front.epic === undefined ? undefined : store.byId.value.get(front.epic);
  const release = board?.releases.find((one) => one.id === front.release);
  return (
    <div class="props">
      <Row label="Status">
        <span class="prop-static">
          <StatusIcon status={front.status} size={14} />
          {statusLabel(front.status)}
        </span>
      </Row>
      <Row label="Assignee">
        <span class="prop-static">
          {holder === undefined ? null : <Mark actor={holder} size="sm" />}
          {holder === undefined ? 'Nobody' : actorName(holder)}
          {holder !== undefined && isAgent(holder) ? <Hidden> (agent)</Hidden> : null}
        </span>
      </Row>
      <Row label="Priority">
        <span class="prop-static">
          <PriorityIcon priority={front.priority} size={14} />
          {priorityLabel(front.priority)}
        </span>
      </Row>
      <Row label="Type">
        <Value text={typeWord(front.type)} />
      </Row>
      <Row label="Points">
        <Value text={front.points === undefined ? undefined : String(front.points)} />
      </Row>
      <Row label="Time estimate">
        <Value
          text={front.estimate_minutes === undefined ? undefined : hm(front.estimate_minutes)}
        />
      </Row>
      <TicketTimeValues id={front.id} estimate={front.estimate_minutes} />
      <Row label="Labels">
        <Labels front={front} live={false} known={[]} />
      </Row>
      <Row label="Sprint">
        <Value
          text={
            sprint === undefined
              ? front.sprint
              : `${sprint.id} · ${sprint.name}${sprint.status === 'active' ? ' (active)' : ''}`
          }
        />
      </Row>
      {front.type === 'epic' ? null : (
        <Row label="Epic">
          <Value text={epic === undefined ? front.epic : `${epic.id} · ${epic.title}`} />
        </Row>
      )}
      {front.release === undefined ? null : (
        <Row label="Release">
          <Value
            text={release?.name === undefined ? front.release : `${release.id} · ${release.name}`}
          />
        </Row>
      )}
      {front.due === undefined ? null : (
        <Row label="Due">
          <Value text={shortDate(front.due)} />
        </Row>
      )}
      {front.parent === undefined ? null : (
        <Row label="Parent">
          <Value text={front.parent} />
        </Row>
      )}
      {front.branch === undefined ? null : (
        <Row label="Branch">
          <Value text={front.branch} />
        </Row>
      )}
      {front.pr === undefined ? null : (
        <Row label="Pull request">
          <PullRequest ticket={front.id} pr={front.pr} />
        </Row>
      )}
      {reposText(front) === undefined ? null : (
        <Row label="Repositories">
          <Value text={reposText(front)} />
        </Row>
      )}
    </div>
  );
}

/** The fields that fold behind "More fields" when empty, as the button names them. */
const FIELD_NAMES: Record<string, string> = {
  release: 'Release',
  due: 'Due',
  parent: 'Parent',
  branch: 'Branch',
  pr: 'Pull request',
  repos: 'Repositories',
};

/** A ticket's repositories as one line, or nothing (D-165). */
function reposText(front: Front): string | undefined {
  const repos = 'repos' in front ? front.repos : undefined;
  return repos === undefined || repos.length === 0 ? undefined : repos.join(', ');
}

export function Fields({ front, live }: { front: Front; live: boolean }) {
  const clara = useClara();
  // Opened for one ticket only: the next ticket opens folded again.
  const [moreFor, setMoreFor] = useState<string | undefined>(undefined);
  const more = moreFor === front.id;
  if (!canChange(clara)) return <ReadFields front={front} />;
  const { store } = clara;
  const board = store.board.value;
  const id = front.id;
  const field = (name: string) => `${id}-field-${name}`;
  const holder = front.assignee;

  const known = [...new Set(store.cards.value.flatMap((card) => card.labels))].sort();
  const epics = store.cards.value.filter((card) => card.type === 'epic' && card.id !== id);
  const sprints = (board?.sprints ?? []).filter(
    (sprint) => sprint.status !== 'closed' || sprint.id === front.sprint,
  );
  const releases = (board?.releases ?? []).filter(
    (release) => release.status !== 'released' || release.id === front.release,
  );

  const text = (
    name: 'branch' | 'pr' | 'parent' | 'due',
    label: string,
    placeholder: string,
    type: 'text' | 'date' = 'text',
  ) => (
    <Row label={label} htmlFor={field(name)}>
      <InlineInput
        id={field(name)}
        type={type}
        value={front[name] ?? ''}
        placeholder={live ? placeholder : 'None'}
        readOnly={!live}
        onSave={(value) =>
          saveField(
            clara,
            front,
            name,
            clearable(name === 'parent' ? value.toUpperCase() : value),
            value === '' ? `Cleared ${label.toLowerCase()} on ${id}.` : `Saved ${id}.`,
          )
        }
      />
    </Row>
  );

  return (
    <div class="props">
      <Row label="Status">
        {live ? (
          <PickerButton
            kind="status"
            id={id}
            name="Status"
            shortcut="s"
            value={statusLabel(front.status)}
          >
            <StatusIcon status={front.status} size={14} />
            {statusLabel(front.status)}
          </PickerButton>
        ) : (
          <span class="prop-static">
            <StatusIcon status={front.status} size={14} />
            {statusLabel(front.status)}
          </span>
        )}
      </Row>
      <Row label="Assignee">
        {live ? (
          <PickerButton
            kind="assignee"
            id={id}
            name="Assignee"
            shortcut="a"
            value={holder === undefined ? 'Nobody' : actorName(holder)}
          >
            {holder === undefined ? null : <Mark actor={holder} size="sm" />}
            {holder === undefined ? 'Nobody' : actorName(holder)}
            {holder !== undefined && isAgent(holder) ? <Hidden> (agent)</Hidden> : null}
          </PickerButton>
        ) : (
          <span class="prop-static">{holder === undefined ? 'Nobody' : actorName(holder)}</span>
        )}
      </Row>
      <Row label="Priority">
        {live ? (
          <PickerButton
            kind="priority"
            id={id}
            name="Priority"
            shortcut="p"
            value={priorityLabel(front.priority)}
          >
            <PriorityIcon priority={front.priority} size={14} />
            {priorityLabel(front.priority)}
          </PickerButton>
        ) : (
          <span class="prop-static">{priorityLabel(front.priority)}</span>
        )}
      </Row>
      <Row label="Type" htmlFor={field('type')}>
        <InlineSelect
          id={field('type')}
          value={front.type}
          disabled={!live}
          options={TICKET_TYPES.map((type) => ({
            value: type,
            label: typeWord(type),
          }))}
          onSave={(type) => saveField(clara, front, 'type', type, `${id} is now a ${type}.`)}
        />
      </Row>
      <Row label="Points" htmlFor={field('points')}>
        <InlineInput
          id={field('points')}
          type="number"
          min={0}
          max={1000}
          step="any"
          value={front.points === undefined ? '' : String(front.points)}
          placeholder={live ? 'Estimate' : 'None'}
          readOnly={!live}
          onSave={(value) =>
            saveField(
              clara,
              front,
              'points',
              value === '' ? null : Number(value),
              value === '' ? `Cleared the points on ${id}.` : `Set ${id} to ${value} points.`,
            )
          }
        />
      </Row>
      <Row label="Time estimate">
        <EstimateField key={front.id} front={front} live={live} />
      </Row>
      <TicketTimeValues id={front.id} estimate={front.estimate_minutes} />
      <Row label="Labels">
        <Labels front={front} live={live} known={known} />
      </Row>
      <Row label="Sprint" htmlFor={field('sprint')}>
        <InlineSelect
          id={field('sprint')}
          value={front.sprint ?? NONE}
          disabled={!live}
          options={[
            { value: NONE, label: 'None' },
            ...sprints.map((sprint) => ({
              value: sprint.id,
              label: `${sprint.id} · ${sprint.name}${sprint.status === 'active' ? ' (active)' : ''}`,
            })),
          ]}
          onSave={(sprint) =>
            saveField(
              clara,
              front,
              'sprint',
              clearable(sprint),
              sprint === NONE ? `Took ${id} out of its sprint.` : `Put ${id} in ${sprint}.`,
            )
          }
        />
      </Row>
      {front.type === 'epic' ? null : (
        <Row label="Epic" htmlFor={field('epic')}>
          <InlineSelect
            id={field('epic')}
            value={front.epic ?? NONE}
            disabled={!live}
            options={[
              { value: NONE, label: 'None' },
              ...epics.map((epic) => ({ value: epic.id, label: `${epic.id} · ${epic.title}` })),
              ...(front.epic !== undefined && !epics.some((epic) => epic.id === front.epic)
                ? [{ value: front.epic, label: front.epic }]
                : []),
            ]}
            onSave={(epic) =>
              saveField(
                clara,
                front,
                'epic',
                clearable(epic),
                epic === NONE ? `Took ${id} out of its epic.` : `Put ${id} under ${epic}.`,
              )
            }
          />
        </Row>
      )}
      {live ? (
        <Row label="Why" htmlFor={field('why')}>
          <input
            id={field('why')}
            class="prop-why"
            type="text"
            maxLength={500}
            autoComplete="off"
            placeholder="A reason for the next change to priority, points or sprint"
            value={clara.ui.why.value?.id === id ? clara.ui.why.value.text : ''}
            onInput={(event) => {
              clara.ui.why.value = { id, text: event.currentTarget.value };
            }}
          />
        </Row>
      ) : null}
      {(() => {
        // Fields most tickets leave empty fold behind "More fields", so the ones in use stand out.
        const rows = [
          {
            key: 'release',
            filled: front.release !== undefined,
            node: (
              <Row label="Release" htmlFor={field('release')}>
                <InlineSelect
                  id={field('release')}
                  value={front.release ?? NONE}
                  disabled={!live}
                  options={[
                    { value: NONE, label: 'None' },
                    ...releases.map((release) => ({
                      value: release.id,
                      label:
                        release.name === undefined ? release.id : `${release.id} · ${release.name}`,
                    })),
                  ]}
                  onSave={(release) =>
                    saveField(
                      clara,
                      front,
                      'release',
                      clearable(release),
                      release === NONE
                        ? `Took ${id} out of its release.`
                        : `Put ${id} in ${release}.`,
                    )
                  }
                />
              </Row>
            ),
          },
          {
            key: 'due',
            filled: front.due !== undefined,
            node: text('due', 'Due', 'No date', 'date'),
          },
          {
            key: 'parent',
            filled: front.parent !== undefined,
            node: text('parent', 'Parent', 'A ticket id'),
          },
          {
            key: 'branch',
            filled: front.branch !== undefined,
            node: text('branch', 'Branch', 'A git branch'),
          },
          {
            key: 'pr',
            filled: front.pr !== undefined,
            node: text('pr', 'Pull request', 'A number or address'),
          },
          {
            key: 'repos',
            filled: reposText(front) !== undefined,
            node: (
              <Row label="Repositories" htmlFor={field('repos')}>
                <InlineInput
                  id={field('repos')}
                  value={reposText(front) ?? ''}
                  placeholder={live ? 'acme/api, acme/web' : 'None'}
                  readOnly={!live}
                  onSave={(value) => {
                    const repos = value
                      .split(/[,\s]+/)
                      .map((repo) => repo.trim())
                      .filter((repo) => repo !== '');
                    return updateTicket(
                      clara,
                      id,
                      { repos },
                      { repos } as Partial<Card>,
                      repos.length === 0 ? `Cleared the repositories on ${id}.` : `Saved ${id}.`,
                    );
                  }}
                />
              </Row>
            ),
          },
        ];
        const empty = rows.filter((row) => !row.filled);
        return (
          <>
            {rows
              .filter((row) => row.filled)
              .map((row) => (
                <Fragment key={row.key}>{row.node}</Fragment>
              ))}
            {empty.length === 0 ? null : more ? (
              empty.map((row) => <Fragment key={row.key}>{row.node}</Fragment>)
            ) : (
              <button type="button" class="props-more" onClick={() => setMoreFor(front.id)}>
                More fields
                <span class="props-more-names">
                  {empty.map((row) => FIELD_NAMES[row.key]).join(', ')}
                </span>
              </button>
            )}
          </>
        );
      })()}
    </div>
  );
}
