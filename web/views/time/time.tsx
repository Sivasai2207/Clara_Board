import { useRef, useState } from 'preact/hooks';
import {
  allocations,
  dayAdd,
  hm,
  monday,
  scopeEpic,
  summarize,
  type TimeData,
  validDate,
  type Worklog,
} from '../../../library/time/model.js';
import { Dialog } from '../../components/dialog.js';
import { DurationSelect, validDuration } from '../../components/duration-select.js';
import { lazy } from '../../components/lazy.js';
import { Button, Field } from '../../components/ui.js';
import { PlusIcon } from '../../icons.js';
import { actorName } from '../../lib/format.js';
import { canChange, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { isRefusal } from '../../state/store.js';
import { type Draft, LogDialog, Logs, token, useTime } from './common.js';

const dateLabel = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const TABS = ['Monthly', 'Weekly', 'Overview', 'Work logs', 'Roadmap'] as const;
const OrgEffort = lazy(() =>
  import('../organization/native-effort.js').then((m) => m.NativeEffort),
);
const TABS_WITH_EFFORT = [...TABS, 'Team effort', 'My effort'] as const;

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
  const org = organizationProject();
  const effortTab = org?.canManage ? 'Team effort' : 'My effort';
  const tabs = org ? ([...TABS, effortTab] as const) : TABS;
  const initialTab = router.route.value.params.view;
  const [tab, setTab] = useState<(typeof TABS_WITH_EFFORT)[number]>(
    org && (initialTab === 'team' || initialTab === 'my')
      ? effortTab
      : (TABS.find((t) => t.toLowerCase().replace(' ', '-') === initialTab) ?? 'Monthly'),
  );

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
  const addRef = useRef<HTMLButtonElement>(null);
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
    (l) => (!cell || l.ticket === cell) && allocations(l).some((a) => a.date === day),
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
            {name === 'Person' ? actorName(x) : x}
          </option>
        ))}
      </select>
    </label>
  );
  const open = (id: string) => router.openTicket(id);
  const addDate = tab !== 'Monthly' && tab !== 'Weekly' && (day < start || day > end) ? start : day;
  const canAdd = edit && validDate(addDate) && addDate <= data.today && start <= end;
  const add = () => {
    if (canAdd) setDraft({ date: addDate, ticket: cell || undefined });
  };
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
        {tabs.map((t) => (
          <Button
            key={t}
            kind={tab === t ? 'primary' : 'quiet'}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              setCell('');
              if (org)
                router.setParams({
                  view:
                    t === 'Team effort'
                      ? 'team'
                      : t === 'My effort'
                        ? 'my'
                        : t.toLowerCase().replace(' ', '-'),
                });
            }}
          >
            {t}
          </Button>
        ))}
      </nav>
      {org && tab === effortTab ? (
        <OrgEffort />
      ) : (
        <>
          <div class="insights-bar time-bar">
            <div class="time-actions time-period">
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
                  setCell('');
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
                  if (e.currentTarget.value) {
                    setSelected(`${e.currentTarget.value}-01`);
                    setCell('');
                  }
                }}
              />
            </div>
            {edit && (
              <div class="time-actions time-primary">
                <Button
                  ref={addRef}
                  kind="primary"
                  icon={<PlusIcon />}
                  disabled={!canAdd}
                  aria-describedby={!canAdd ? 'time-future-reason' : 'time-selection'}
                  onClick={add}
                >
                  Add time
                </Button>
                {(!org || org.admin) && (
                  <Button kind="quiet" onClick={() => setSettings(true)}>
                    Time settings
                  </Button>
                )}
              </div>
            )}
          </div>
          <p id="time-selection" class="time-selection insights-span">
            Selected: {dateLabel(addDate)}
            {cell ? ` · ${cell}` : ''}
          </p>
          {edit ? (
            !canAdd && (
              <p id="time-future-reason" class="report-empty">
                Select today or a past date to add time
              </p>
            )
          ) : (
            <p class="report-empty">Read-only time tracking</p>
          )}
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
          <div class="report-stats time-kpis">
            {[
              ['Logged time', hm(report.total)],
              ['Current completion', `${report.done} / ${report.count}`],
              ['Current estimate', report.estimated ? hm(report.planned) : 'Not estimated'],
              ['Remaining (lifetime)', report.estimated ? hm(report.remaining) : '—'],
            ].map(([k, v]) => (
              <div class="report-stat" key={k}>
                <span class="report-stat-label">{k}</span>
                <strong class="report-stat-value">{v}</strong>
              </div>
            ))}
          </div>
          {tab === 'Monthly' && (
            <section class="report-section">
              <h2 class="report-heading">Monthly calendar</h2>
              <section
                class="time-scroll time-calendar-scroll"
                aria-label="Monthly calendar, scroll to see all days and week totals"
              >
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
                        aria-current={d === data.today ? 'date' : undefined}
                        aria-pressed={d === day}
                        onClick={() => {
                          setSelected(d);
                          setCell('');
                        }}
                      >
                        <span>
                          {Number(d.slice(8))}
                          {d === data.today && <span aria-hidden="true"> •</span>}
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
                        <span class="visually-hidden">{d}</span>
                      </button>
                    )),
                    <div key={`${w[0]}total`} class="time-week-total">
                      {hm(w.reduce((s, d) => s + total(d), 0))}
                      {data.target && <small>/ {hm(data.target)}</small>}
                    </div>,
                  ])}
                </div>
              </section>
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
                              aria-pressed={cell === r.ticket.id && day === d}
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
              <h2 class="report-heading report-heading-row time-day-heading">
                <span>
                  {dateLabel(day)}
                  {cell ? ` · ${cell}` : ''}
                </span>
                <span class="report-count">{hm(total(day, cell || undefined))}</span>
              </h2>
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
                          (100 * total(d)) /
                            Math.max(1, ...report.entries.map((e) => total(e.date))),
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
                <select
                  class="select"
                  value={sort}
                  onChange={(e) => setSort(e.currentTarget.value)}
                >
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
                            <button
                              type="button"
                              class="time-link"
                              onClick={() => open(r.ticket.id)}
                            >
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
                      {g} · {tickets.find((t) => t.id === g)?.title ?? ''} · {r.done}/{r.count} done
                      · {r.count ? Math.round((r.done / r.count) * 100) : 0}% · {hm(r.total)} logged
                      ·{' '}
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
            <LogDialog
              draft={draft}
              data={data}
              saved={setData}
              close={() => {
                setDraft(undefined);
                if (!draft.log) requestAnimationFrame(() => addRef.current?.focus());
              }}
            />
          )}
          {settings && <Settings data={data} saved={setData} close={() => setSettings(false)} />}
        </>
      )}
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
  const [target, setTarget] = useState(data.target);
  const [error, setError] = useState('');
  async function save() {
    if (target !== undefined && !validDuration(target, 10080)) return;
    const r = await store.act<TimeData>(
      'time.settings',
      { timezone, target: target ?? null, request_id: token() },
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
        <Button
          kind="primary"
          disabled={target !== undefined && !validDuration(target, 10080)}
          onClick={() => void save()}
        >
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
        <Field id="time-goal-hours" label="Weekly target (optional)">
          <DurationSelect
            id="time-goal"
            label="Weekly target (optional)"
            value={target}
            onChange={setTarget}
            max={10080}
            optional
          />
        </Field>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
