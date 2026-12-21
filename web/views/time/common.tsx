import { useEffect, useRef, useState } from 'preact/hooks';
import {
  allocations,
  duration,
  elapsed,
  hm,
  type TimeData,
  type Timer,
  validDate,
  type Worklog,
} from '../../../library/time/model.js';
import { Dialog } from '../../components/dialog.js';
import { Actor, Button, Field } from '../../components/ui.js';
import { canChange, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { isRefusal } from '../../state/store.js';

export const token = () => crypto.randomUUID();
function ownsTime(log: Worklog, actor: string | undefined): boolean {
  const mapping = organizationProject()?.legacyActor;
  return log.actor === actor || (!!mapping && log.actor === mapping);
}
export function useTime() {
  const { store } = useClara();
  const version = store.board.value?.version;
  const [data, setData] = useState<TimeData>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void store.read<TimeData>('time.report').then((r) => {
      if (!live) return;
      if (isRefusal(r)) setError(r.message);
      else {
        setData(r);
        setError('');
      }
    });
    return () => {
      live = false;
    };
  }, [store, version]);
  return { data, error, setData };
}
export type Draft = { ticket?: string; date: string; log?: Worklog; fixedTicket?: boolean };
export function LogDialog({
  draft,
  data,
  close,
  saved,
}: {
  draft: Draft;
  data: TimeData;
  close: () => void;
  saved: (d: TimeData) => void;
}) {
  const { store } = useClara();
  const [ticket, setTicket] = useState(draft.ticket ?? '');
  const [date, setDate] = useState(draft.date);
  const [text, setText] = useState(draft.log ? hm(draft.log.minutes) : '');
  const [note, setNote] = useState(draft.log?.note ?? '');
  const [reason, setReason] = useState('');
  const correcting = !!draft.log && !ownsTime(draft.log, store.me.value);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picked = data.tickets.find((t) => t.id === ticket);
  const req = useRef(token());
  const min = duration(text);
  const valid =
    (draft.log !== undefined || picked !== undefined) &&
    validDate(date) &&
    date <= data.today &&
    min !== undefined &&
    Number.isInteger(min) &&
    min > 0 &&
    min <= 1440 &&
    (!correcting || (organizationProject()?.admin === true && reason.trim().length > 0));
  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    const l = draft.log;
    const r = await store.act<TimeData>(
      l ? 'worklog.edit' : 'worklog.add',
      {
        ...(l ? { id: l.id, revision: l.revision } : { ticket }),
        date,
        minutes: min,
        ...(correcting ? { reason: reason.trim() } : { note }),
        request_id: req.current,
      },
      { quiet: true, done: correcting ? 'Time corrected' : 'Time logged' },
    );
    setBusy(false);
    if (isRefusal(r)) {
      setError(`${r.message} ${r.hint}`);
      return;
    }
    saved(r.value);
    close();
  }
  return (
    <Dialog
      open
      title={correcting ? 'Correct time' : draft.log ? 'Edit time' : 'Log time'}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" disabled={!valid || busy} onClick={() => void save()}>
            {correcting ? 'Save correction' : 'Save time'}
          </Button>
        </>
      }
    >
      <div class="form">
        {draft.log || (draft.fixedTicket && picked) ? (
          <p>
            {draft.ticket} · {picked?.title}
          </p>
        ) : (
          <>
            {ticket && !picked && (
              <p role="alert">The selected ticket is no longer available. Select another ticket.</p>
            )}
            <Field id="time-search" label="Find ticket">
              <input
                class="input"
                id="time-search"
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
            </Field>
            <Field id="time-ticket" label="Ticket">
              <select
                id="time-ticket"
                class="select"
                value={ticket}
                onChange={(e) => setTicket(e.currentTarget.value)}
              >
                <option value="">Select ticket</option>
                {data.tickets
                  .filter(
                    (t) =>
                      t.id === ticket ||
                      `${t.id} ${t.title}`.toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.id} · {t.title}
                    </option>
                  ))}
              </select>
            </Field>
          </>
        )}
        <Field id="time-date" label="Study date">
          <input
            id="time-date"
            class="input"
            type="date"
            max={data.today}
            value={date}
            onInput={(e) => setDate(e.currentTarget.value)}
          />
        </Field>
        <Field id="time-duration" label="Duration" hint="Minutes or e.g. 2h 30m (maximum 24h).">
          <input
            id="time-duration"
            class="input"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </Field>
        <details>
          <summary>Enter hours and minutes separately</summary>
          <div class="form-row">
            <Field id="time-hours" label="Hours">
              <input
                class="input"
                id="time-hours"
                type="number"
                min={0}
                max={23}
                step={1}
                value={min === undefined ? '' : Math.floor(min / 60)}
                onInput={(e) => {
                  const h = Number(e.currentTarget.value);
                  setText(
                    Number.isInteger(h) && h >= 0 && h <= 23
                      ? String(h * 60 + ((min ?? 0) % 60))
                      : 'invalid',
                  );
                }}
              />
            </Field>
            <Field id="time-minutes" label="Minutes">
              <input
                class="input"
                id="time-minutes"
                type="number"
                min={0}
                max={59}
                step={1}
                value={min === undefined ? '' : min % 60}
                onInput={(e) => {
                  const m = Number(e.currentTarget.value);
                  setText(
                    Number.isInteger(m) && m >= 0 && m <= 59
                      ? String(Math.floor((min ?? 0) / 60) * 60 + m)
                      : 'invalid',
                  );
                }}
              />
            </Field>
          </div>
        </details>
        {correcting && draft.log ? (
          <>
            <p>
              Correcting time for <Actor actor={draft.log.actor} />. The original author and private
              note are preserved; your reason is recorded in the audit.
            </p>
            <Field
              id="time-correction-reason"
              label="Correction reason"
              hint="Required; maximum 500 characters."
            >
              <textarea
                id="time-correction-reason"
                class="textarea"
                maxLength={500}
                required
                value={reason}
                onInput={(e) => setReason(e.currentTarget.value)}
              />
            </Field>
          </>
        ) : (
          <Field id="time-note" label="Note">
            <textarea
              id="time-note"
              class="textarea"
              maxLength={1000}
              value={note}
              onInput={(e) => setNote(e.currentTarget.value)}
            />
          </Field>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
function ReviewTimer({
  timer,
  data,
  onClose,
  saved,
}: {
  timer: Timer;
  data: TimeData;
  onClose: () => void;
  saved: (d: TimeData) => void;
}) {
  const { store } = useClara();
  const ms = elapsed(timer, new Date().toISOString());
  const [text, setText] = useState(hm(ms > 0 ? Math.max(1, Math.round(ms / 60000)) : 0));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const req = useRef(token());
  const min = duration(text);
  const long = ms > 86400000 || (min ?? 0) > 1440;
  async function action(name: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    const r = await store.act<TimeData>(
      name,
      { id: timer.id, request_id: name === 'timer.finalize' ? req.current : token(), ...extra },
      { quiet: true },
    );
    setBusy(false);
    if (isRefusal(r)) {
      setError(r.message);
      return;
    }
    saved(r.value);
    onClose();
  }
  return (
    <Dialog
      open
      title="Review stopped timer"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Later</Button>
          <Button
            kind="primary"
            disabled={busy || !min || !Number.isInteger(min) || min < 1 || (long && !confirm)}
            onClick={() =>
              void action('timer.finalize', { minutes: min, note, confirm_long: confirm })
            }
          >
            Save time
          </Button>
        </>
      }
    >
      <p>
        <strong>{timer.ticket}</strong> · {data.tickets.find((t) => t.id === timer.ticket)?.title}
      </p>
      <p>
        Started {timer.intervals[0]?.start ?? timer.start} · stopped {timer.stopped}
      </p>
      <div class="form">
        <Field id="review-duration" label="Duration">
          <input
            id="review-duration"
            class="input"
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </Field>
        <Field id="review-note" label="Note">
          <textarea
            id="review-note"
            class="textarea"
            value={note}
            maxLength={1000}
            onInput={(e) => setNote(e.currentTarget.value)}
          />
        </Field>
        {long && (
          <label>
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.currentTarget.checked)}
            />{' '}
            Confirm long session
          </label>
        )}
        <div class="time-actions">
          <Button disabled={busy} onClick={() => void action('timer.resume')}>
            Resume
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm('Discard this timer?'))
                void action('timer.discard', { confirm: true });
            }}
          >
            Discard
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':');
}
function TimerControls({
  data,
  ticket,
  saved,
  compact = false,
}: {
  data: TimeData;
  ticket?: string;
  saved: (d: TimeData) => void;
  compact?: boolean;
}) {
  const clara = useClara();
  const { store, router } = clara;
  const [review, setReview] = useState<Timer>();
  const [busy, setBusy] = useState(false);
  const timer = data.timer;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!timer || timer.stopped) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timer?.id, timer?.stopped]);
  if (!canChange(clara)) return null;
  async function start() {
    if (!ticket) return;
    setBusy(true);
    const r = await store.act<TimeData>('timer.start', { ticket, request_id: token() });
    setBusy(false);
    if (!isRefusal(r)) saved(r.value);
  }
  async function stop() {
    if (!timer) return;
    if (timer.stopped) {
      setReview(timer);
      return;
    }
    setBusy(true);
    const r = await store.act<TimeData>('timer.stop', { id: timer.id, request_id: token() });
    setBusy(false);
    if (!isRefusal(r)) {
      saved(r.value);
      setReview(r.value.timer);
    }
  }
  return (
    <>
      {timer && (compact || ticket === timer.ticket) ? (
        <div class={compact ? 'time-actions time-timer-compact' : 'time-actions'}>
          <Button size="sm" kind="quiet" onClick={() => router.openTicket(timer.ticket)}>
            {timer.ticket} ·{' '}
            {timer.stopped ? 'Review' : formatElapsed(elapsed(timer, new Date(now).toISOString()))}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void stop()}>
            {timer.stopped ? 'Review' : 'Stop timer'}
          </Button>
        </div>
      ) : ticket ? (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            if (timer) {
              if (window.confirm('Stop existing timer and review it before starting another?'))
                void stop();
            } else void start();
          }}
        >
          Start timer
        </Button>
      ) : null}
      {review && (
        <ReviewTimer
          timer={review}
          data={data}
          onClose={() => setReview(undefined)}
          saved={saved}
        />
      )}
    </>
  );
}
export function HeaderTimer() {
  const { data, setData } = useTime();
  return data?.timer ? <TimerControls data={data} saved={setData} compact /> : null;
}
/** Cross-author deletion is an audited correction rather than an anonymous browser prompt. */
function CorrectDeleteDialog({
  log,
  close,
  saved,
}: {
  log: Worklog;
  close: () => void;
  saved: (d: TimeData) => void;
}) {
  const { store } = useClara();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const req = useRef(token());
  async function remove() {
    if (busy || !reason.trim()) return;
    setBusy(true);
    const r = await store.act<TimeData>(
      'worklog.delete',
      { id: log.id, revision: log.revision, reason: reason.trim(), request_id: req.current },
      { quiet: true, done: 'Time correction saved' },
    );
    setBusy(false);
    if (isRefusal(r)) {
      setError(r.message);
      return;
    }
    saved(r.value);
    close();
  }
  return (
    <Dialog
      open
      title="Delete another person’s work log"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" disabled={busy || !reason.trim()} onClick={() => void remove()}>
            Delete work log
          </Button>
        </>
      }
    >
      <div class="form">
        <p>
          {log.ticket} · {log.date} · {hm(log.minutes)} · <Actor actor={log.actor} />
        </p>
        <p>
          The entry will be removed from reported totals, with its original record and the
          correction retained in history.
        </p>
        <Field
          id="delete-correction-reason"
          label="Correction reason"
          hint="Required; maximum 500 characters."
        >
          <textarea
            class="textarea"
            id="delete-correction-reason"
            required
            maxLength={500}
            value={reason}
            onInput={(e) => setReason(e.currentTarget.value)}
          />
        </Field>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
export function Logs({
  logs,
  data,
  saved,
  edit,
  selectedDate,
}: {
  selectedDate?: string;
  logs: Worklog[];
  data: TimeData;
  saved: (d: TimeData) => void;
  edit: (d: Draft) => void;
}) {
  const clara = useClara();
  const { store, router } = clara;
  const [page, setPage] = useState(0);
  const [deleting, setDeleting] = useState<Worklog>();
  const per = 25;
  const admin = organizationProject()?.admin === true;
  async function remove(l: Worklog) {
    if (admin && !ownsTime(l, store.me.value)) {
      setDeleting(l);
      return;
    }
    if (!window.confirm('Delete this work log?')) return;
    const r = await store.act<TimeData>(
      'worklog.delete',
      { id: l.id, revision: l.revision, request_id: token() },
      { done: 'Time deleted' },
    );
    if (!isRefusal(r)) saved(r.value);
  }
  if (!logs.length)
    return (
      <p class="report-empty time-empty">
        {selectedDate ? 'No time logged on this day.' : 'No time logged.'}
      </p>
    );
  const p = Math.min(page, Math.floor((logs.length - 1) / per));
  return (
    <>
      <div class="time-scroll">
        <table class="report-table time-logs">
          <thead>
            <tr>
              <th>Date</th>
              <th>Ticket</th>
              <th>Person</th>
              <th>Time</th>
              <th>Note</th>
              <th>Source</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {logs.slice(p * per, (p + 1) * per).map((l) => (
              <tr key={l.id}>
                <td data-label="Date">{selectedDate ?? l.date}</td>
                <td data-label="Ticket">
                  <button
                    class="time-link"
                    type="button"
                    onClick={() => router.openTicket(l.ticket)}
                  >
                    {l.ticket}
                  </button>
                  <small>{data.tickets.find((t) => t.id === l.ticket)?.title}</small>
                </td>
                <td data-label="Person">
                  <Actor actor={l.actor} />
                </td>
                <td data-label="Time">
                  {hm(
                    selectedDate
                      ? (allocations(l).find((a) => a.date === selectedDate)?.minutes ?? 0)
                      : l.minutes,
                  )}
                </td>
                <td data-label="Note">{l.note}</td>
                <td data-label="Source">{l.source}</td>
                <td>
                  {canChange(clara) && (admin || ownsTime(l, store.me.value)) && (
                    <div class="time-actions">
                      <Button
                        size="sm"
                        onClick={() => edit({ ticket: l.ticket, date: l.date, log: l })}
                      >
                        Edit
                      </Button>
                      <Button size="sm" kind="danger" onClick={() => void remove(l)}>
                        Delete
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {logs.length > per && (
        <div class="time-actions">
          <Button disabled={p === 0} onClick={() => setPage(p - 1)}>
            Previous
          </Button>
          <span>
            {p + 1} / {Math.ceil(logs.length / per)}
          </span>
          <Button disabled={(p + 1) * per >= logs.length} onClick={() => setPage(p + 1)}>
            Next
          </Button>
        </div>
      )}
      {deleting && (
        <CorrectDeleteDialog log={deleting} close={() => setDeleting(undefined)} saved={saved} />
      )}
    </>
  );
}
export function TicketWorklogs({ id }: { id: string }) {
  const clara = useClara();
  const { data, error, setData } = useTime();
  const [draft, setDraft] = useState<Draft>();
  if (!data)
    return (
      <section class="panel-section">
        <h3>Work log</h3>
        <p>{error || 'Loading…'}</p>
      </section>
    );
  return (
    <section class="panel-section">
      <h3 class="panel-section-title">Work log</h3>
      <div class="time-actions">
        <TimerControls data={data} ticket={id} saved={setData} />
        {canChange(clara) && (
          <Button
            size="sm"
            onClick={() => setDraft({ ticket: id, date: data.today, fixedTicket: true })}
          >
            Log time
          </Button>
        )}
      </div>
      <Logs
        logs={data.logs.filter((l) => l.ticket === id)}
        data={data}
        saved={setData}
        edit={setDraft}
      />
      {draft && (
        <LogDialog draft={draft} data={data} saved={setData} close={() => setDraft(undefined)} />
      )}
    </section>
  );
}
export function TicketTimeValues({ id, estimate }: { id: string; estimate?: number }) {
  const { data } = useTime();
  const ownOnly = organizationProject() !== undefined && !organizationProject()?.canManage;
  const actual = data?.logs.filter((l) => l.ticket === id).reduce((s, l) => s + l.minutes, 0);
  const descendants =
    data?.tickets.filter((t) => {
      let cur = t;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.parent === id || cur.epic === id) return true;
        const parent = cur.parent ?? cur.epic;
        if (!parent) return false;
        const next = data.tickets.find((x) => x.id === parent);
        if (!next) return false;
        cur = next;
      }
      return false;
    }) ?? [];
  const childIds = new Set(descendants.map((t) => t.id));
  const childActual =
    data?.logs.filter((l) => childIds.has(l.ticket)).reduce((s, l) => s + l.minutes, 0) ?? 0;
  return (
    <>
      <div class="prop">
        <span class="prop-label">{ownOnly ? 'My time spent' : 'Time spent'}</span>
        <div class="prop-value">
          <span class="prop-static">
            {actual === undefined ? '—' : hm(actual)}
            {descendants.length > 0 ? ` direct / ${hm(childActual)} descendants` : ''}
          </span>
        </div>
      </div>
      <div class="prop">
        <span class="prop-label">{ownOnly ? 'Estimate − my time' : 'Remaining'}</span>
        <div class="prop-value">
          <span class="prop-static">
            {estimate === undefined || actual === undefined
              ? '—'
              : actual > estimate
                ? `Over by ${hm(actual - estimate)}`
                : hm(estimate - actual)}
          </span>
        </div>
      </div>
    </>
  );
}
