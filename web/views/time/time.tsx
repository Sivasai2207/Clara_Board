import { useEffect, useRef, useState } from 'preact/hooks';
import {
  allocations,
  dayAdd,
  duration,
  elapsed,
  hm,
  monday,
  scopeEpic,
  summarize,
  type TimeData,
  type Timer,
  type Worklog,
} from '../../../library/time/model.js';
import { Dialog } from '../../components/dialog.js';
import { Actor, Button, EmptyState, Field } from '../../components/ui.js';
import { canChange, useClara } from '../../state/context.js';
import { isRefusal } from '../../state/store.js';

const token = () => crypto.randomUUID();
const _empty: TimeData = { logs: [], tickets: [], timezone: 'America/New_York', today: '' };
function useTime() {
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
type Draft = { ticket?: string; date: string; log?: Worklog };
function LogDialog({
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
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const req = useRef(token());
  const min = duration(text);
  const valid =
    ticket !== '' &&
    date !== '' &&
    date <= data.today &&
    min !== undefined &&
    Number.isInteger(min) &&
    min > 0 &&
    min <= 1440;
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
        note,
        request_id: req.current,
      },
      { quiet: true, done: 'Time logged' },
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
      title={draft.log ? 'Edit time' : 'Log time'}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" disabled={!valid || busy} onClick={() => void save()}>
            Save time
          </Button>
        </>
      }
    >
      <div class="form">
        {draft.ticket ? (
          <p>
            {draft.ticket} · {data.tickets.find((t) => t.id === ticket)?.title}
          </p>
        ) : (
          <>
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
        <Field id="time-note" label="Note">
          <textarea
            id="time-note"
            class="textarea"
            maxLength={1000}
            value={note}
            onInput={(e) => setNote(e.currentTarget.value)}
          />
        </Field>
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
function Logs({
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
  const per = 25;
  async function remove(l: Worklog) {
    if (!window.confirm('Delete this work log?')) return;
    const r = await store.act<TimeData>(
      'worklog.delete',
      { id: l.id, revision: l.revision, request_id: token() },
      { done: 'Time deleted' },
    );
    if (!isRefusal(r)) saved(r.value);
  }
  if (!logs.length) return <EmptyState title="No time logged" />;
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
                      ? (allocations(l, data.timezone).find((a) => a.date === selectedDate)
                          ?.minutes ?? 0)
                      : l.minutes,
                  )}
                </td>
                <td data-label="Note">{l.note}</td>
                <td data-label="Source">{l.source}</td>
                <td>
                  {canChange(clara) && store.me.value === l.actor && (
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
          <Button size="sm" onClick={() => setDraft({ ticket: id, date: data.today })}>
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
        <span class="prop-label">Time spent</span>
        <div class="prop-value">
          <span class="prop-static">
            {actual === undefined ? '—' : hm(actual)}
            {descendants.length > 0 ? ` direct / ${hm(childActual)} descendants` : ''}
          </span>
        </div>
      </div>
      <div class="prop">
        <span class="prop-label">Remaining</span>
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
const TABS = ['Monthly', 'Weekly', 'Overview', 'Work logs', 'Roadmap'] as const;
function csv(logs: Worklog[]) {
  const quote = (s: unknown) => {
    let x = String(s ?? '');
    if (/^[\s]*[=+@-]/.test(x)) x = `'${x}`;
    return `"${x.replaceAll('"', '""')}"`;
  };
  const rows = [
    ['Date', 'Ticket', 'Person', 'Minutes', 'Note', 'Source'],
    ...logs.map((l) => [l.date, l.ticket, l.actor, l.minutes, l.note, l.source]),
  ];
  const url = URL.createObjectURL(
    new Blob([rows.map((r) => r.map(quote).join(',')).join('\r\n')], { type: 'text/csv' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'clara-worklogs.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function TimeView() {
  const clara = useClara();
  const { router } = clara;
  const { data, error, setData } = useTime();
  const [draft, setDraft] = useState<Draft>();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Monthly');
  const [selected, setSelected] = useState('');
  const [actor, setActor] = useState('');
  const [epic, setEpic] = useState('');
  const [sprint, setSprint] = useState('');
  const [status, setStatus] = useState('');
  const [label, setLabel] = useState('');
  const [query, setQuery] = useState('');
  const [cell, setCell] = useState('');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [sort, setSort] = useState('ticket');
  const [allWeekTickets, setAllWeekTickets] = useState(false);
  const [settings, setSettings] = useState(false);
  if (!data)
    return (
      <div class="insights">
        <p role="status">{error || 'Loading time tracking…'}</p>
      </div>
    );
  const edit = canChange(clara);
  const day = selected || data.today;
  const month = day.slice(0, 7);
  const first = `${month}-01`;
  const nextMonth = dayAdd(`${dayAdd(first, 32).slice(0, 7)}-01`, 0);
  const last = dayAdd(nextMonth, -1);
  const week = monday(day);
  const start = tab === 'Weekly' ? week : customStart && tab !== 'Monthly' ? customStart : first;
  const end =
    tab === 'Weekly' ? dayAdd(week, 6) : customEnd && tab !== 'Monthly' ? customEnd : last;
  const tickets = data.tickets.filter(
    (t) =>
      (!epic || scopeEpic(t, data.tickets) === epic) &&
      (!sprint || t.sprint === sprint) &&
      (!status || t.status === status) &&
      (!label || t.labels.includes(label)),
  );
  const report = summarize(data, start, end, tickets, actor);
  const total = (d: string, id?: string) =>
    report.entries
      .filter((e) => e.date === d && (!id || e.log.ticket === id))
      .reduce((s, e) => s + e.minutes, 0);
  const days = Array.from({ length: 7 }, (_, i) => dayAdd(week, i));
  const months = Array.from(
    { length: Math.ceil((Date.parse(last) - Date.parse(monday(first))) / 86400000 / 7 + 1 / 7) },
    (_, i) => Array.from({ length: 7 }, (_, j) => dayAdd(monday(first), i * 7 + j)),
  );
  const logs = [...new Map(report.entries.map((e) => [e.log.id, e.log])).values()]
    .filter(
      (l) =>
        !query || `${l.ticket} ${l.note} ${l.actor}`.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  const daily = logs.filter(
    (l) =>
      (!cell || l.ticket === cell) && allocations(l, data.timezone).some((a) => a.date === day),
  );
  const selectedRows = report.rows.filter(
    (r) => r.period > 0 || (allWeekTickets && !r.ticket.archived && r.ticket.type !== 'epic'),
  );
  const allActors = [...new Set(data.logs.map((l) => l.actor))];
  const select = (name: string, value: string, set: (v: string) => void, items: string[]) => (
    <label>
      {name}
      <select class="select" value={value} onChange={(e) => set(e.currentTarget.value)}>
        <option value="">All</option>
        {items.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </label>
  );
  const open = (id: string) => router.openTicket(id);
  const add = (date = day, ticket?: string) => setDraft({ date, ticket });
  const move = (n: number) => {
    setCell('');
    setSelected(
      tab === 'Weekly'
        ? dayAdd(week, n * 7)
        : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1))
            .toISOString()
            .slice(0, 10),
    );
  };
  return (
    <div class="insights time-view">
      <nav class="time-actions time-tabs" aria-label="Time tracking views">
        {TABS.map((t) => (
          <Button
            key={t}
            kind={tab === t ? 'primary' : 'quiet'}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              setCell('');
            }}
          >
            {t}
          </Button>
        ))}
      </nav>
      <div class="time-actions time-bar">
        <Button aria-label="Previous period" onClick={() => move(-1)}>
          ‹
        </Button>
        <strong>
          {tab === 'Weekly'
            ? `${week} – ${dayAdd(week, 6)}`
            : new Date(`${first}T12:00:00Z`).toLocaleDateString('en-US', {
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              })}
        </strong>
        <Button aria-label="Next period" onClick={() => move(1)}>
          ›
        </Button>
        <Button
          onClick={() => {
            setSelected(data.today);
            setCustomStart('');
            setCustomEnd('');
          }}
        >
          Today
        </Button>
        <input
          aria-label="Choose month"
          type="month"
          class="input"
          value={month}
          onInput={(e) => {
            if (e.currentTarget.value) setSelected(`${e.currentTarget.value}-01`);
          }}
        />
        {edit && (
          <Button
            kind="primary"
            onClick={() => add(day.localeCompare(data.today) > 0 ? data.today : day)}
          >
            Log time
          </Button>
        )}
        {edit && (
          <Button kind="quiet" onClick={() => setSettings(true)}>
            Time settings
          </Button>
        )}
      </div>
      <div class="time-filters">
        {select('Person', actor, setActor, allActors)}
        {select(
          'Epic',
          epic,
          setEpic,
          data.tickets.filter((t) => t.type === 'epic').map((t) => t.id),
        )}
        {select('Sprint', sprint, setSprint, [
          ...new Set(data.tickets.flatMap((t) => (t.sprint ? [t.sprint] : []))),
        ])}
        {select('Status', status, setStatus, [...new Set(data.tickets.map((t) => t.status))])}
        {select('Label', label, setLabel, [...new Set(data.tickets.flatMap((t) => t.labels))])}
        <Button
          kind="quiet"
          onClick={() => {
            setActor('');
            setEpic('');
            setSprint('');
            setStatus('');
            setLabel('');
            setQuery('');
          }}
        >
          Clear filters
        </Button>
      </div>
      {tab !== 'Monthly' && tab !== 'Weekly' && (
        <div class="time-actions">
          <label>
            From{' '}
            <input
              class="input"
              type="date"
              value={customStart || first}
              onInput={(e) => setCustomStart(e.currentTarget.value)}
            />
          </label>
          <label>
            To{' '}
            <input
              class="input"
              type="date"
              value={customEnd || last}
              onInput={(e) => setCustomEnd(e.currentTarget.value)}
            />
          </label>
        </div>
      )}
      <div class="time-kpis">
        {[
          ['Logged time', hm(report.total)],
          ['Current completion', `${report.done} / ${report.count}`],
          ['Current estimate', report.estimated ? hm(report.planned) : 'Not estimated'],
          ['Remaining (lifetime)', report.estimated ? hm(report.remaining) : '—'],
        ].map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {tab === 'Monthly' && (
        <section class="report-section">
          <h2 class="report-heading">Monthly calendar</h2>
          <div class="time-calendar">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Week*'].map((x) => (
              <div class="time-cal-head" key={x}>
                {x}
              </div>
            ))}
            {months.flatMap((w) => [
              ...w.map((d) => (
                <button
                  type="button"
                  key={d}
                  class={`time-day ${d === day ? 'selected' : ''} ${d.slice(0, 7) !== month ? 'outside' : ''}`}
                  aria-label={`${d} ${hm(total(d))}`}
                  aria-pressed={d === day}
                  onClick={() => {
                    setSelected(d);
                    setCell('');
                  }}
                >
                  <span>
                    {Number(d.slice(8))}
                    {d === data.today ? ' •' : ''}
                  </span>
                  <strong>{total(d) ? hm(total(d)) : '—'}</strong>
                  <small>
                    {report.entries.filter((e) => e.date === d).length || ''}
                    {total(d) ? ' log(s)' : ''}
                  </small>
                  {report.entries
                    .filter((e) => e.date === d)
                    .slice(0, 3)
                    .map((e) => (
                      <span
                        key={e.log.id}
                        class="time-day-task"
                        title={data.tickets.find((t) => t.id === e.log.ticket)?.title}
                      >
                        {e.log.ticket} · {hm(e.minutes)}
                        <span class="time-day-title">
                          {data.tickets.find((t) => t.id === e.log.ticket)?.title}
                        </span>
                      </span>
                    ))}
                </button>
              )),
              <div key={`${w[0]}total`} class="time-week-total">
                {hm(w.reduce((s, d) => s + total(d), 0))}
                {data.target && <small>/ {hm(data.target)}</small>}
              </div>,
            ])}
          </div>
          <p class="time-muted">* Week totals are in-month contributions · {data.timezone}</p>
        </section>
      )}
      {tab === 'Weekly' && (
        <section class="report-section">
          <h2 class="report-heading">Weekly timesheet</h2>
          <label>
            <input
              type="checkbox"
              checked={allWeekTickets}
              onChange={(e) => setAllWeekTickets(e.currentTarget.checked)}
            />{' '}
            Show all tickets (including empty rows)
          </label>
          <div class="time-scroll">
            <table class="report-table time-week">
              <thead>
                <tr>
                  <th>Ticket</th>
                  {days.map((d) => (
                    <th key={d}>{d.slice(5)}</th>
                  ))}
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {selectedRows.map((r) => (
                  <tr key={r.ticket.id}>
                    <th>
                      <button type="button" class="time-link" onClick={() => open(r.ticket.id)}>
                        {r.ticket.id}
                      </button>
                      <small>{r.ticket.title}</small>
                    </th>
                    {days.map((d) => (
                      <td key={d}>
                        <Button
                          size="sm"
                          kind="quiet"
                          aria-label={`${r.ticket.id} ${d} ${hm(total(d, r.ticket.id))}`}
                          onClick={() => {
                            setSelected(d);
                            setCell(r.ticket.id);
                          }}
                        >
                          {total(d, r.ticket.id) ? hm(total(d, r.ticket.id)) : '—'}
                        </Button>
                      </td>
                    ))}
                    <td>{hm(r.period)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total</th>
                  {days.map((d) => (
                    <td key={d}>{hm(total(d))}</td>
                  ))}
                  <td>{hm(report.total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}
      {(tab === 'Monthly' || tab === 'Weekly') && (
        <section class="report-section">
          <div class="time-actions">
            <h2 class="report-heading">
              {day}
              {cell ? ` · ${cell}` : ''}
            </h2>
            {edit && day <= data.today && (
              <Button onClick={() => add(day, cell || undefined)}>Add time</Button>
            )}
          </div>
          <Logs logs={daily} selectedDate={day} data={data} saved={setData} edit={setDraft} />
        </section>
      )}
      {tab === 'Work logs' && (
        <section class="report-section">
          <div class="time-actions">
            <input
              class="input"
              aria-label="Search logs"
              placeholder="Search logs"
              value={query}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <Button
              onClick={() =>
                csv(
                  report.entries
                    .filter((e) => logs.some((l) => l.id === e.log.id))
                    .map((e) => ({ ...e.log, date: e.date, minutes: e.minutes })),
                )
              }
            >
              Export CSV
            </Button>
          </div>
          <Logs logs={logs} data={data} saved={setData} edit={setDraft} />
        </section>
      )}
      {tab === 'Overview' && (
        <section class="report-section">
          <h2 class="report-heading">Study by date</h2>
          <div class="time-chart" role="img" aria-label="Daily study minutes">
            {[...new Set(report.entries.map((e) => e.date))].sort().map((d) => (
              <div key={d} title={`${d}: ${hm(total(d))}`}>
                <span
                  style={{
                    height: `${Math.max(
                      5,
                      (100 * total(d)) / Math.max(1, ...report.entries.map((e) => total(e.date))),
                    )}%`,
                  }}
                />
                <small>{d.slice(5)}</small>
              </div>
            ))}
          </div>
          <h2 class="report-heading">Task breakdown</h2>
          <label>
            Sort{' '}
            <select class="select" value={sort} onChange={(e) => setSort(e.currentTarget.value)}>
              <option value="ticket">Ticket</option>
              <option value="time">Time in period</option>
              <option value="remaining">Remaining</option>
            </select>
          </label>
          <div class="time-scroll">
            <table class="report-table">
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>Status</th>
                  <th>Estimate</th>
                  <th>Period</th>
                  <th>Lifetime</th>
                  <th>Remaining</th>
                </tr>
              </thead>
              <tbody>
                {[...report.rows]
                  .sort((a, b) =>
                    sort === 'time'
                      ? b.period - a.period
                      : sort === 'remaining'
                        ? (b.remaining ?? 0) - (a.remaining ?? 0)
                        : a.ticket.id.localeCompare(b.ticket.id),
                  )
                  .map((r) => (
                    <tr key={r.ticket.id}>
                      <td>
                        <button type="button" class="time-link" onClick={() => open(r.ticket.id)}>
                          {r.ticket.id} · {r.ticket.title}
                        </button>
                      </td>
                      <td>{r.ticket.status}</td>
                      <td>{r.ticket.estimate_minutes ? hm(r.ticket.estimate_minutes) : '—'}</td>
                      <td>{hm(r.period)}</td>
                      <td>{hm(r.lifetime)}</td>
                      <td>{r.remaining === undefined ? '—' : hm(r.remaining)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {tab === 'Roadmap' && (
        <section class="report-section">
          <h2 class="report-heading">Current roadmap</h2>
          {[
            ...new Set(
              tickets
                .filter((t) => t.type !== 'epic')
                .map((t) => scopeEpic(t, data.tickets) ?? 'Unassigned'),
            ),
          ].map((g) => {
            const group = tickets.filter(
              (t) => (scopeEpic(t, data.tickets) ?? 'Unassigned') === g || t.id === g,
            );
            const r = summarize(data, start, end, group, actor);
            return (
              <details key={g} open>
                <summary>
                  {g} · {tickets.find((t) => t.id === g)?.title ?? ''} · {r.done}/{r.count} done ·{' '}
                  {r.count ? Math.round((r.done / r.count) * 100) : 0}% · {hm(r.total)} logged ·{' '}
                  {r.estimated
                    ? `${hm(r.planned)} estimate / ${hm(r.remaining)} remaining`
                    : 'Not estimated'}
                </summary>
                <ul>
                  {r.rows.map((x) => (
                    <li key={x.ticket.id}>
                      <button type="button" class="time-link" onClick={() => open(x.ticket.id)}>
                        {x.ticket.id} {x.ticket.title}
                      </button>{' '}
                      · {x.ticket.status} · {hm(x.period)} period / {hm(x.lifetime)} lifetime
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </section>
      )}
      {draft && (
        <LogDialog draft={draft} data={data} close={() => setDraft(undefined)} saved={setData} />
      )}
      {settings && <Settings data={data} saved={setData} close={() => setSettings(false)} />}
    </div>
  );
}
function Settings({
  data,
  saved,
  close,
}: {
  data: TimeData;
  saved: (d: TimeData) => void;
  close: () => void;
}) {
  const { store } = useClara();
  const [timezone, setTimezone] = useState(data.timezone);
  const [target, setTarget] = useState(data.target ? hm(data.target) : '');
  const [error, setError] = useState('');
  async function save() {
    const r = await store.act<TimeData>(
      'time.settings',
      { timezone, target: target.trim() ? duration(target) : null, request_id: token() },
      { quiet: true },
    );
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
      title="Time tracking settings"
      onClose={close}
      footer={
        <Button kind="primary" onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <div class="form">
        <Field id="time-zone" label="Board timezone (IANA)">
          <input
            class="input"
            id="time-zone"
            value={timezone}
            onInput={(e) => setTimezone(e.currentTarget.value)}
          />
        </Field>
        <Field id="time-goal" label="Weekly target (optional)">
          <input
            class="input"
            id="time-goal"
            value={target}
            onInput={(e) => setTarget(e.currentTarget.value)}
          />
        </Field>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
