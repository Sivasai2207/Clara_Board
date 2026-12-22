import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { dayAdd, hm } from '../../../library/time/model.js';
import { Button, EmptyState } from '../../components/ui.js';
import { encode, projectHref, useResource } from './api.js';
import { Heading, Load, Metric, Table } from './parts.js';

type Option = { id: string; name: string };
type Row = Option & {
  minutes: number;
  distinctItems: number;
  peopleCount: number;
  completedItems: number;
};
type PeriodRow = { date: string; minutes: number };
type Item = {
  projectId: string;
  projectName: string;
  ticketId: string;
  title: string;
  status: string;
  minutes: number;
};
interface EffortData {
  start: string;
  end: string;
  timezoneLabel: string;
  totalMinutes: number;
  distinctItems: number;
  peopleCount: number;
  completedItems: number;
  legacyMinutes: number;
  rows: Row[];
  people: Row[];
  teams: Row[];
  projects: Row[];
  days: PeriodRow[];
  weeks: PeriodRow[];
  items: Item[];
  ownOnly: boolean;
  rowCount: number;
  itemCount: number;
  nextRowOffset: number | null;
  nextItemOffset: number | null;
  revision?: string;
  filters: { people: Option[]; teams: Option[]; projects: Option[]; workspaces: Option[] };
}
function DateTable({ rows, title }: { rows: PeriodRow[]; title: string }) {
  const titleId = useId();
  const chart = useRef<HTMLElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = chart.current;
    if (!element) return;
    const measure = () =>
      setOverflows(
        element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [rows]);
  const max = Math.max(1, ...rows.map((r) => r.minutes));
  return (
    <div class="org-surface">
      <h2 id={titleId}>{title}</h2>
      <section
        ref={chart}
        class="org-chart"
        aria-labelledby={titleId}
        tabIndex={overflows ? 0 : undefined}
      >
        {rows.length ? (
          rows.map((r) => (
            <div key={r.date} class="org-chart-row">
              <span>{r.date}</span>
              <div class="org-chart-track">
                <span class="org-chart-bar" style={{ width: (r.minutes / max) * 100 + '%' }} />
              </div>
              <strong>{hm(r.minutes)}</strong>
            </div>
          ))
        ) : (
          <p class="org-muted">No logged time.</p>
        )}
      </section>
    </div>
  );
}
export function Effort({
  base,
  title = 'Effort analytics',
  organization = false,
  project,
  drilldown,
}: {
  base: string;
  title?: string;
  organization?: boolean;
  project?: { wid: string; pid: string };
  drilldown?: 'person' | 'team';
}) {
  const initial = new URLSearchParams(location.hash.split('?')[1] ?? '');
  // Native project tabs have their own route preference, not an effort API filter.
  initial.delete('view');
  for (const k of ['rowOffset', 'itemOffset', 'revision', 'limit']) initial.delete(k);
  const [month, setMonth] = useState(initial.get('month') ?? new Date().toISOString().slice(0, 7));
  const [start, setStart] = useState(initial.get('start') ?? '');
  const [end, setEnd] = useState(initial.get('end') ?? '');
  const [group, setGroup] = useState(initial.get('groupBy') ?? 'person');
  const [person, setPerson] = useState(initial.get('personId') ?? '');
  const [team, setTeam] = useState(initial.get('teamId') ?? '');
  const [workspace, setWorkspace] = useState(initial.get('workspaceId') ?? '');
  const [projectId, setProjectId] = useState(initial.get('projectId') ?? '');
  const [status, setStatus] = useState(initial.get('status') ?? '');
  const [itemType, setItemType] = useState(initial.get('type') ?? '');
  const [epic, setEpic] = useState(initial.get('epic') ?? '');
  const [sprint, setSprint] = useState(initial.get('sprint') ?? '');
  const [label, setLabel] = useState(initial.get('label') ?? '');
  const [period, setPeriod] = useState(start && end ? 'custom' : 'month');
  const [paging, setPaging] = useState<{ row: number; item: number; revision?: string }>({
    row: 0,
    item: 0,
  });
  const [go, setGo] = useState(0);
  const [applied, setApplied] = useState(() => initial.toString());
  const query =
    applied ||
    new URLSearchParams({
      month: new Date().toISOString().slice(0, 7),
      groupBy: 'person',
    }).toString();
  const reportGroup = new URLSearchParams(query).get('groupBy') ?? 'person';
  const pageParams = new URLSearchParams(query);
  if (paging.row || paging.item) {
    pageParams.set('rowOffset', String(paging.row));
    pageParams.set('itemOffset', String(paging.item));
    if (paging.revision) pageParams.set('revision', paging.revision);
  }
  const r = useResource<EffortData>(base + '?' + pageParams.toString(), go);
  const f = r.data?.filters;
  const own = r.data?.ownOnly;
  const formQuery = () => {
    const q = new URLSearchParams();
    if (period === 'custom') {
      q.set('start', start);
      q.set('end', end);
    } else if (period === 'week') {
      q.set('start', start);
      q.set('end', dayAdd(start, 6));
    } else q.set('month', month);
    q.set('groupBy', group);
    for (const [k, v] of Object.entries({
      personId: person,
      teamId: team,
      workspaceId: workspace,
      projectId,
      status,
      type: itemType,
      epic,
      sprint,
      label,
    }))
      if (v) q.set(k, v);
    return q.toString();
  };
  const remember = (query: string) => {
    setApplied(query);
    setPaging({ row: 0, item: 0 });
    setGo((v) => v + 1);
    const path = location.hash.split('?')[0] ?? '';
    const q = new URLSearchParams(query);
    const nativeView = new URLSearchParams(location.hash.split('?')[1] ?? '').get('view');
    if (nativeView) q.set('view', nativeView);
    history.replaceState(history.state, '', path + '?' + q.toString());
  };
  const apply = () => remember(formQuery());
  const reset = () => {
    setPerson('');
    setTeam('');
    setWorkspace('');
    setProjectId('');
    setStatus('');
    setItemType('');
    setEpic('');
    setSprint('');
    setLabel('');
    const q = new URLSearchParams(formQuery());
    for (const k of [
      'personId',
      'teamId',
      'workspaceId',
      'projectId',
      'status',
      'type',
      'epic',
      'sprint',
      'label',
    ])
      q.delete(k);
    remember(q.toString());
  };
  const pick = (label: string, value: string, change: (s: string) => void, options: Option[]) => (
    <label class="org-filter">
      {label}
      <select class="select" value={value} onChange={(e) => change(e.currentTarget.value)}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
  const drill = (row: Row) =>
    organization &&
    !drilldown &&
    ['person', 'team'].includes(reportGroup) &&
    row.id &&
    !['legacy', 'unassigned'].includes(row.id.toLowerCase()) ? (
      <a href={'/#/organization/effort/' + reportGroup + '/' + encode(row.id) + '?' + query}>
        {row.name}
      </a>
    ) : (
      row.name
    );
  const data = r.data;
  return (
    <div class="org-effort">
      <Heading
        title={own ? 'My effort' : title}
        description="Recorded time, work items and contributions. Not a productivity score."
        actions={
          data && (
            <a
              class="button button-secondary"
              href={base + '/export?' + query}
              download="clara-effort.csv"
            >
              Export CSV
            </a>
          )
        }
      />
      <section class="org-surface">
        <div class="org-filters">
          <label class="org-filter">
            Period
            <select
              class="select"
              value={period}
              onChange={(e) => {
                const v = e.currentTarget.value;
                setPeriod(v);
                if (v !== 'month' && !start) setStart(month + '-01');
                if (v === 'custom' && !end) setEnd(month + '-28');
              }}
            >
              <option value="month">Month</option>
              <option value="week">Week starting</option>
              <option value="custom">Date range</option>
            </select>
          </label>
          {period === 'month' ? (
            <label class="org-filter">
              Month
              <input
                class="input"
                type="month"
                value={month}
                onInput={(e) => setMonth(e.currentTarget.value)}
              />
            </label>
          ) : (
            <label class="org-filter">
              From
              <input
                class="input"
                type="date"
                value={start}
                onInput={(e) => setStart(e.currentTarget.value)}
              />
            </label>
          )}
          {period === 'custom' && (
            <label class="org-filter">
              Through
              <input
                class="input"
                type="date"
                value={end}
                onInput={(e) => setEnd(e.currentTarget.value)}
              />
            </label>
          )}
          {!own && (
            <label class="org-filter">
              Group by
              <select
                class="select"
                value={group}
                onChange={(e) => setGroup(e.currentTarget.value)}
              >
                <option value="person">Person</option>
                <option value="team">Team</option>
                <option value="project">Project</option>
              </select>
            </label>
          )}
          {f && !own && (
            <>
              {organization && pick('Workspace', workspace, setWorkspace, f.workspaces)}
              {!project && pick('Project', projectId, setProjectId, f.projects)}
              {drilldown !== 'team' && pick('Team', team, setTeam, f.teams)}
              {drilldown !== 'person' && pick('Person', person, setPerson, f.people)}
            </>
          )}
          <label class="org-filter">
            Work item type
            <select
              class="select"
              value={itemType}
              onChange={(e) => setItemType(e.currentTarget.value)}
            >
              <option value="">All</option>
              {['task', 'story', 'bug', 'chore', 'spike', 'epic'].map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          {['status', 'epic', 'sprint', 'label'].map((key, i) => {
            const vals = [status, epic, sprint, label];
            const setters = [setStatus, setEpic, setSprint, setLabel];
            return (
              <label class="org-filter" key={key}>
                {key[0]?.toUpperCase() + key.slice(1)}
                <input
                  class="input"
                  placeholder="All"
                  value={vals[i]}
                  onInput={(e) => setters[i]?.(e.currentTarget.value)}
                />
              </label>
            );
          })}
          <div class="org-actions">
            <Button
              kind="primary"
              disabled={
                (period === 'custom' && (!start || !end || start > end)) ||
                (period === 'week' && !start) ||
                (period === 'month' && !month)
              }
              onClick={apply}
            >
              Apply filters
            </Button>
            <Button kind="quiet" onClick={reset}>
              Clear filters
            </Button>
          </div>
        </div>
      </section>
      {!data ? (
        <Load
          error={r.error}
          retry={() => {
            setPaging({ row: 0, item: 0 });
            r.retry();
          }}
        />
      ) : (
        <>
          <p class="org-muted">
            {data.start} through {data.end} · {data.timezoneLabel}
          </p>
          <div class="org-metrics">
            <Metric title="Time logged" value={hm(data.totalMinutes)} />
            <Metric title="Distinct work items" value={data.distinctItems} />
            <Metric title="People with time" value={data.peopleCount} />
            <Metric title="Currently completed" value={data.completedItems} />
          </div>
          {data.legacyMinutes > 0 && (
            <p role="status" class="org-notice">
              {hm(data.legacyMinutes)} is attributed to legacy or unmapped identities.
            </p>
          )}
          <section class="org-surface">
            <h2>
              {reportGroup === 'team'
                ? 'By team'
                : reportGroup === 'project'
                  ? 'By project'
                  : 'By person'}
            </h2>
            <Table
              heads={['Name', 'Time logged', 'Work items', 'People', 'Completed items']}
              rows={data.rows.map((row) => [
                drill(row),
                hm(row.minutes),
                row.distinctItems,
                row.peopleCount,
                row.completedItems,
              ])}
              empty="No effort in this date range"
            />
            {data.rowCount > 50 && (
              <div class="org-actions">
                <Button
                  disabled={!paging.row}
                  onClick={() =>
                    setPaging({
                      ...paging,
                      row: Math.max(0, paging.row - 50),
                      revision: data.revision,
                    })
                  }
                >
                  Previous people / teams
                </Button>
                <span class="org-muted">
                  {paging.row + 1}–{paging.row + data.rows.length} of {data.rowCount}
                </span>
                <Button
                  disabled={data.nextRowOffset === null}
                  onClick={() =>
                    setPaging({ ...paging, row: data.nextRowOffset ?? 0, revision: data.revision })
                  }
                >
                  Next people / teams
                </Button>
              </div>
            )}
          </section>
          <div class="org-grid">
            <DateTable title="Weekly totals" rows={data.weeks} />
            <DateTable title="Daily totals" rows={data.days} />
          </div>
          <section class="org-surface">
            <h2>Work items</h2>
            <Table
              heads={['Project', 'Work item', 'Current status', 'Time logged']}
              rows={data.items.map((item) => [
                item.projectName,
                project ? (
                  <a
                    href={projectHref(
                      project.wid,
                      item.projectId,
                      'tickets/' + encode(item.ticketId),
                    )}
                  >
                    {item.ticketId} · {item.title}
                  </a>
                ) : (
                  item.ticketId + ' · ' + item.title
                ),
                item.status,
                hm(item.minutes),
              ])}
            />
            {data.itemCount > 50 && (
              <div class="org-actions">
                <Button
                  disabled={!paging.item}
                  onClick={() =>
                    setPaging({
                      ...paging,
                      item: Math.max(0, paging.item - 50),
                      revision: data.revision,
                    })
                  }
                >
                  Previous work items
                </Button>
                <span class="org-muted">
                  {paging.item + 1}–{paging.item + data.items.length} of {data.itemCount}
                </span>
                <Button
                  disabled={data.nextItemOffset === null}
                  onClick={() =>
                    setPaging({
                      ...paging,
                      item: data.nextItemOffset ?? 0,
                      revision: data.revision,
                    })
                  }
                >
                  Next work items
                </Button>
              </div>
            )}
          </section>
          {!data.items.length && (
            <EmptyState title="No matching work logs">
              Choose another date range or clear filters.
            </EmptyState>
          )}
        </>
      )}
    </div>
  );
}
