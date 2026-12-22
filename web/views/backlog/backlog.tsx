/**
 * The backlog (SPEC D7): the work not done yet in one ranked list, grouped by the sprint it is
 * planned for. A ticket is dragged, or carried by the keyboard, to another place or another
 * sprint; each group adds a ticket from its foot; tickets chosen with their boxes are edited
 * together. The list may be thousands long, so only the rows on screen are drawn.
 */
import type { TargetedKeyboardEvent, TargetedPointerEvent } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { hm } from '../../../library/time/model.js';
import type { Card, Sprint } from '../../client/types.js';
import { Dialog } from '../../components/dialog.js';
import { DurationSelect, validDuration } from '../../components/duration-select.js';
import { Button, Chip, EmptyState, Hidden, Mark } from '../../components/ui.js';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  PriorityIcon,
  StatusIcon,
} from '../../icons.js';
import {
  actorName,
  dateSpan,
  isAgent,
  PRIORITIES,
  plural,
  priorityLabel,
  STATUSES,
  statusLabel,
} from '../../lib/format.js';
import { isTyping } from '../../shell/keys.js';
import { assignees, moveChange } from '../../state/actions.js';
import { type Clara, canChange, useClara } from '../../state/context.js';
import { formatRoute } from '../../state/router.js';
import { isRefusal } from '../../state/store.js';
import type { Choice } from '../../state/ui.js';
import { pressCard } from '../board/drag.js';
import { useFilter } from '../filter.js';
import {
  type BulkField,
  bulkSteps,
  carry,
  dropSteps,
  type Group,
  groupsOf,
  type Item,
  type Layout,
  layOut,
  placeCarried,
  pointsOf,
  rangeOf,
  type Sizes,
  type Spot,
  spotOf,
  targetAt,
  windowOf,
} from './plan.js';

/** How far beyond the screen rows are drawn, so a quick scroll never shows a gap. */
const EXTRA = 600;
/** Until the page has been measured; `readSizes` takes the real ones from the stylesheet. */
const FIRST_SIZES: Sizes = { head: 48, row: 36, foot: 36, gap: 16 };

const SHOWN_LABELS = 2;

const STATE_LABELS: Readonly<Record<string, string>> = {
  active: 'Active',
  planned: 'Planned',
  closed: 'Closed',
};

const DIRECTIONS: Readonly<Record<string, 'up' | 'down'>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  k: 'up',
  j: 'down',
};

interface Carried {
  id: string;
  from: Spot;
  spot: Spot;
}

/** The sizes the stylesheet gives the list's lines, which change with the screen. */
function readSizes(element: HTMLElement): Sizes {
  const style = getComputedStyle(element);
  const size = (name: string, fallback: number) => {
    const value = Number.parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    head: size('--clara-backlog-head', FIRST_SIZES.head),
    row: size('--clara-backlog-row', FIRST_SIZES.row),
    foot: size('--clara-backlog-foot', FIRST_SIZES.foot),
    gap: size('--clara-backlog-gap', FIRST_SIZES.gap),
  };
}

function sameSizes(a: Sizes, b: Sizes): boolean {
  return a.head === b.head && a.row === b.row && a.foot === b.foot && a.gap === b.gap;
}

/** What a group is called in words: the sprint's name, or "No sprint". */
export function groupTitle(group: Pick<Group, 'value' | 'sprint'>): string {
  if (group.value === null) return 'No sprint';
  return group.sprint === undefined ? group.value : group.sprint.name;
}

function sameSpot(a: Spot, b: Spot): boolean {
  return a.group === b.group && a.index === b.index;
}

/** Puts a ticket at a spot: shown there at once, taken back if the board refuses. */
function dropRow(clara: Clara, card: Card, spot: Spot, groups: readonly Group[]): void {
  const steps = dropSteps(card, spot, groups);
  if (steps.length === 0) return;
  const change: Partial<Card> = Object.assign({}, ...steps.map((step) => step.change));
  const target = groups.find((group) => group.value === spot.group);
  const moved = spot.group !== (card.sprint ?? null);
  void clara.store.actAll(
    steps.map(({ name, input }) => ({ name, input })),
    {
      optimistic: [{ id: card.id, change }],
      done: moved
        ? spot.group === null
          ? `Took ${card.id} out of its sprint.`
          : `Moved ${card.id} to ${target === undefined ? spot.group : groupTitle(target)}.`
        : `Moved ${card.id}.`,
      undo: true,
    },
  );
}

/** Edits every chosen ticket the same way, as one change with one undo. */
function editAll(
  clara: Clara,
  chosen: readonly Card[],
  field: BulkField,
  value: string | null,
  what: string,
): void {
  const steps = bulkSteps(chosen, field, value, (card, to) => moveChange(clara, card, to));
  if (steps.length === 0) return;
  const count = plural(steps.length, 'ticket');
  const done: Record<BulkField, string> = {
    status: `Moved ${count} to ${what}.`,
    assignee: value === null ? `Unassigned ${count}.` : `Assigned ${count} to ${what}.`,
    priority: `Set ${count} to ${what}.`,
    sprint: value === null ? `Took ${count} out of their sprint.` : `Moved ${count} to ${what}.`,
  };
  void clara.store.actAll(
    steps.map(({ name, input }) => ({ name, input })),
    {
      optimistic: steps.map((step) => ({ id: step.input.id as string, change: step.change })),
      done: done[field],
      undo: true,
    },
  );
}

/** The choices a bulk edit offers, as the single-ticket pickers offer them. */
function bulkChoices(
  clara: Clara,
  field: BulkField,
  chosen: readonly Card[],
  sprints: readonly Sprint[],
): Choice[] {
  const all = (test: (card: Card) => boolean) => chosen.length > 0 && chosen.every(test);
  const choice = (
    id: string,
    label: string,
    value: string | null,
    extra: Partial<Choice> = {},
  ) => ({
    id: `bulk-${field}-${id}`,
    label,
    ...extra,
    run: () => editAll(clara, chosen, field, value, label),
  });
  switch (field) {
    case 'status':
      return STATUSES.map((status) =>
        choice(status, statusLabel(status), status, {
          keywords: status,
          icon: <StatusIcon status={status} />,
          current: all((card) => card.status === status),
        }),
      );
    case 'priority':
      return PRIORITIES.map((priority) =>
        choice(priority, priorityLabel(priority), priority, {
          keywords: priority,
          icon: <PriorityIcon priority={priority} />,
          current: all((card) => card.priority === priority),
        }),
      );
    case 'assignee': {
      const me = clara.store.me.value;
      return [
        choice('none', 'Nobody', null, {
          keywords: 'unassigned none',
          current: all((card) => card.assignee === undefined),
        }),
        ...assignees(clara).map((actor) =>
          choice(actor, actorName(actor), actor, {
            keywords: actor,
            group: isAgent(actor) ? 'Agents' : 'People',
            ...(actor === me ? { hint: 'you' } : {}),
            current: all((card) => card.assignee === actor),
          }),
        ),
      ];
    }
    case 'sprint':
      return [
        choice('none', 'No sprint', null, {
          keywords: 'none backlog',
          current: all((card) => card.sprint === undefined),
        }),
        ...sprints
          .filter((sprint) => sprint.status !== 'closed')
          .map((sprint) =>
            choice(sprint.id, sprint.name, sprint.id, {
              keywords: sprint.id,
              hint: STATE_LABELS[sprint.status] ?? sprint.status,
              current: all((card) => card.sprint === sprint.id),
            }),
          ),
      ];
  }
}

const BULK_PICKERS: { field: BulkField; label: string; title: string; placeholder: string }[] = [
  { field: 'status', label: 'Status', title: 'Move the chosen tickets', placeholder: 'Move to…' },
  {
    field: 'assignee',
    label: 'Assignee',
    title: 'Assign the chosen tickets',
    placeholder: 'Assign to…',
  },
  {
    field: 'priority',
    label: 'Priority',
    title: 'Set the chosen tickets’ priority',
    placeholder: 'Priority…',
  },
  {
    field: 'sprint',
    label: 'Sprint',
    title: 'Plan the chosen tickets',
    placeholder: 'Move to sprint…',
  },
];

export function BacklogView() {
  const clara = useClara();
  const { store, router, ui } = clara;
  const changes = canChange(clara);
  const board = store.board.value;
  const query = (router.route.value.params.q ?? '').trim();
  const filter = useFilter(clara, query, board?.version);
  const all = store.cards.value;
  const sprints = board?.sprints ?? [];

  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | undefined>(undefined);
  const [sizes, setSizes] = useState<Sizes>(FIRST_SIZES);
  const [view, setView] = useState({ top: 0, height: 1200 });
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [carried, setCarried] = useState<Carried>();
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<Spot>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string>();
  const [adding, setAdding] = useState<string>();
  const [heard, setHeard] = useState('');

  const groups = useMemo(() => groupsOf(all, sprints, filter.ids), [all, sprints, filter.ids]);
  const shown = useMemo(
    () => (carried === undefined ? groups : placeCarried(groups, carried.id, carried.spot)),
    [groups, carried],
  );
  const layout = useMemo(
    () => layOut(shown, folded, sizes, changes),
    [shown, folded, sizes, changes],
  );
  const order = useMemo(
    () => layout.items.flatMap((item) => (item.kind === 'row' ? [item.card.id] : [])) as string[],
    [layout],
  );
  const latest = useRef<{ groups: readonly Group[]; layout: Layout }>({ groups, layout });
  latest.current = { groups, layout };

  const focusedShown =
    ui.focused.value !== undefined && order.includes(ui.focused.value)
      ? ui.focused.value
      : order[0];

  // Measures the list and follows its scrolling, drawing only what is on screen.
  const listed = board !== undefined && all.length + sprints.length > 0;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const win = element.ownerDocument.defaultView ?? window;
    const measure = () => {
      const next = readSizes(element);
      setSizes((was) => (sameSizes(was, next) ? was : next));
      setView({ top: element.scrollTop, height: element.clientHeight });
    };
    measure();
    let frame = 0;
    const onScroll = () => {
      if (frame !== 0) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        setView({ top: element.scrollTop, height: element.clientHeight });
      });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    const watcher = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watcher?.observe(element);
    return () => {
      element.removeEventListener('scroll', onScroll);
      watcher?.disconnect();
      if (frame !== 0) win.cancelAnimationFrame(frame);
    };
  }, [listed]);

  /** Scrolls the list just enough to show a line. */
  const reveal = (key: string) => {
    const item = latest.current.layout.items.find((each) => each.key === key);
    const element = scroller.current;
    const list = rows.current;
    if (item === undefined || element === null || list === null) return;
    const top = list.offsetTop + item.top;
    const bottom = top + item.height;
    if (top < element.scrollTop) element.scrollTop = top - sizes.gap;
    else if (bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = bottom - element.clientHeight + sizes.gap;
    }
  };

  // After a move by keyboard, the keyboard stays on the ticket that moved.
  useLayoutEffect(() => {
    const id = refocus.current;
    if (id === undefined) return;
    refocus.current = undefined;
    reveal(id);
    root.current
      ?.querySelector<HTMLElement>(`[data-row-face="${id}"]`)
      ?.focus({ preventScroll: true });
  });

  // A carried ticket that leaves the list, or the filter, is let go.
  useEffect(() => {
    if (carried !== undefined && spotOf(groups, carried.id) === undefined) setCarried(undefined);
  }, [groups, carried]);

  // With nothing focused, the first arrow or j puts the keyboard on the list.
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (doc === undefined) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key) || isTyping(event.target)) return;
      const target = event.target as Element | null;
      if (target !== doc.body && target?.id !== 'clara-main') return;
      const id = focusedShown;
      if (id === undefined) return;
      event.preventDefault();
      ui.focused.value = id;
      refocus.current = id;
      setView((was) => ({ ...was }));
    };
    doc.addEventListener('keydown', onKey);
    return () => doc.removeEventListener('keydown', onKey);
  }, [ui, focusedShown]);

  const say = (text: string) => setHeard((was) => (was === text ? `${text} ` : text));

  /** A spot in words, counting the ticket being moved once wherever it is now. */
  const place = (spot: Spot, id: string) => {
    const group = groups.find((each) => each.value === spot.group);
    if (group === undefined) return spot.group ?? 'No sprint';
    const length = group.cards.filter((card) => card.id !== id).length + 1;
    return `${groupTitle(group)}, position ${spot.index + 1} of ${Math.max(length, spot.index + 1)}`;
  };

  const toggle = (id: string, range: boolean) => {
    setSelected((was) => {
      const next = new Set(was);
      if (range && anchor !== undefined)
        for (const each of rangeOf(order, anchor, id)) next.add(each);
      else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setAnchor(id);
  };

  const chosen = groups.flatMap((group) => group.cards).filter((card) => selected.has(card.id));

  const onRowKey = (event: TargetedKeyboardEvent<HTMLDivElement>, card: Card) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const direction = DIRECTIONS[event.key];
    if (carried !== undefined) {
      if (carried.id !== card.id) return;
      if (direction !== undefined) {
        event.preventDefault();
        const spot = carry(groups, carried.spot, direction, card.id, folded);
        setCarried({ ...carried, spot });
        refocus.current = card.id;
        say(`${card.id}, ${place(spot, card.id)}`);
      } else if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        setCarried(undefined);
        refocus.current = card.id;
        if (sameSpot(carried.from, carried.spot)) {
          say(`${card.id} dropped where it was.`);
          return;
        }
        say(`Dropped ${card.id} in ${place(carried.spot, card.id)}.`);
        dropRow(clara, card, carried.spot, groups);
      } else if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') event.preventDefault();
        setCarried(undefined);
        refocus.current = event.key === 'Escape' ? card.id : undefined;
        say(`${card.id} put back in ${place(carried.from, card.id)}.`);
      }
      return;
    }
    // On a board that cannot be changed nothing is picked up or chosen, and Space opens the
    // ticket as Enter does, as it would any button.
    if (event.key === ' ' && changes) {
      event.preventDefault();
      const spot = spotOf(groups, card.id);
      if (spot === undefined) return;
      setCarried({ id: card.id, from: spot, spot });
      say(
        `Picked up ${card.id}, in ${place(spot, card.id)}. Arrow keys move it, Space drops it, Escape puts it back.`,
      );
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      router.openTicket(card.id);
    } else if (event.key === 'x' && changes) {
      event.preventDefault();
      toggle(card.id, event.shiftKey);
    } else if (
      event.key === 'Escape' &&
      selected.size > 0 &&
      router.route.value.ticket === undefined
    ) {
      event.preventDefault();
      setSelected(new Set());
      say('Nothing chosen.');
    } else if (direction !== undefined) {
      event.preventDefault();
      const at = order.indexOf(card.id);
      const next = order[at + (direction === 'up' ? -1 : 1)];
      if (next === undefined) return;
      ui.focused.value = next;
      refocus.current = next;
    }
  };

  const onRowPointer = (event: TargetedPointerEvent<HTMLDivElement>, card: Card) => {
    // A row on a board that cannot be changed is only clicked open, never dragged.
    if (!changes || carried !== undefined || root.current === null) return;
    pressCard<Spot>(
      event,
      card.id,
      event.currentTarget,
      root.current,
      {
        start: (id) => setDragging(id),
        over: (target) => setOver(target),
        drop: (id, target) => {
          setDragging(undefined);
          setOver(undefined);
          const moving = store.byId.value.get(id);
          if (moving !== undefined) dropRow(clara, moving, target, latest.current.groups);
        },
        cancel: () => {
          setDragging(undefined);
          setOver(undefined);
        },
      },
      (x, y) => {
        const element = scroller.current;
        const list = rows.current;
        if (element === null || list === null) return undefined;
        const box = element.getBoundingClientRect();
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) return undefined;
        return targetAt(latest.current.layout, y - list.getBoundingClientRect().top, card.id);
      },
    );
  };

  const addSprint = async () => {
    const answer = await store.act<{ sprint: Sprint }>('sprint.create', {});
    if (isRefusal(answer)) return;
    const sprint = answer.value.sprint;
    store.notify({
      tone: 'info',
      message: `Added ${sprint.id}, ${sprint.name}.`,
      action: {
        label: 'Open',
        run: () => router.go({ view: 'sprint', sprint: sprint.id, params: {} }),
      },
    });
  };

  if (board === undefined) return null;
  if (!listed) {
    return (
      <div class="backlog backlog-empty">
        {changes ? (
          <EmptyState
            title="Nothing planned yet"
            action={
              <Button
                kind="primary"
                icon={<PlusIcon />}
                onClick={() => (ui.creating.value = { status: 'backlog' })}
              >
                Add a ticket
              </Button>
            }
          >
            The backlog lists the work to do, ranked and grouped by sprint.
          </EmptyState>
        ) : (
          <EmptyState title="Nothing planned yet">
            The backlog lists the work to do, ranked and grouped by sprint. The board’s people plan
            it with <code>clara</code> in its repository, and the next export shows it here.
          </EmptyState>
        )}
      </div>
    );
  }

  const keep = new Set<string>();
  if (focusedShown !== undefined) keep.add(focusedShown);
  if (adding !== undefined) keep.add(`${adding}/add`);
  if (carried !== undefined) keep.add(carried.id);
  const drawn = windowOf(layout, view.top, view.height, EXTRA, keep);

  const classes = ['backlog'];
  if (dragging !== undefined) classes.push('backlog-dragging');
  if (chosen.length > 0) classes.push('backlog-choosing');

  const total = groups.reduce((sum, group) => sum + group.cards.length, 0);
  const unfiltered = groupsOf(all, sprints).reduce((sum, group) => sum + group.cards.length, 0);

  // Where a dragged ticket would land: a line above or below a row, or the empty group.
  const target =
    over === undefined ? undefined : groups.find((group) => group.value === over.group);
  const others = target?.cards.filter((card) => card.id !== dragging) ?? [];
  const before = over === undefined ? undefined : others[over.index]?.id;
  const after = over !== undefined && before === undefined ? others.at(-1)?.id : undefined;

  return (
    <div ref={root} class={classes.join(' ')}>
      <div class="backlog-bar">
        <p class="board-count">
          {filter.ids === undefined
            ? `${plural(total, 'ticket')} to do`
            : `${plural(total, 'ticket')} of ${unfiltered} match`}
        </p>
        {filter.refusal === undefined ? null : (
          <p class="board-notice" role="alert">
            The filter cannot be read: {filter.refusal.message} {filter.refusal.hint} Every ticket
            is shown.
          </p>
        )}
        {changes ? (
          <Button size="sm" icon={<PlusIcon size={14} />} class="backlog-new" onClick={addSprint}>
            Add a sprint
          </Button>
        ) : null}
      </div>
      {chosen.length === 0 ? null : (
        <section class="backlog-bulk" aria-label="Edit the chosen tickets">
          <p class="backlog-bulk-count">{plural(chosen.length, 'ticket')} chosen</p>
          {BULK_PICKERS.map((picker) => (
            <Button
              key={picker.field}
              size="sm"
              onClick={() => {
                ui.picker.value = {
                  title: picker.title,
                  placeholder: picker.placeholder,
                  choices: bulkChoices(clara, picker.field, chosen, sprints),
                };
              }}
            >
              {picker.label}
            </Button>
          ))}
          <Button size="sm" kind="quiet" onClick={() => setSelected(new Set())}>
            Clear the choice
          </Button>
        </section>
      )}
      <div ref={scroller} class="backlog-scroll">
        <div ref={rows} class="backlog-rows" style={{ height: `${layout.height}px` }}>
          {drawn.map((item) => (
            <Line
              key={item.key}
              item={item}
              folded={folded.has(item.group.key)}
              onFold={() => {
                const next = new Set(folded);
                if (next.has(item.group.key)) next.delete(item.group.key);
                else next.add(item.group.key);
                setFolded(next);
              }}
              target={over !== undefined && over.group === item.group.value}
              adding={adding === item.group.key}
              onAdding={(open) => setAdding(open ? item.group.key : undefined)}
              row={
                item.kind === 'row'
                  ? {
                      tabbable: item.card.id === focusedShown,
                      lifted: item.card.id === dragging || item.card.id === carried?.id,
                      chosen: selected.has(item.card.id),
                      ...(item.card.id === before ? { drop: 'before' as const } : {}),
                      ...(item.card.id === after ? { drop: 'after' as const } : {}),
                      onKey: onRowKey,
                      onPointer: onRowPointer,
                      onChoose: changes ? toggle : undefined,
                    }
                  : undefined
              }
            />
          ))}
        </div>
      </div>
      <div class="visually-hidden" aria-live="assertive" aria-atomic="true">
        {heard}
      </div>
    </div>
  );
}

interface RowProps {
  tabbable: boolean;
  lifted: boolean;
  chosen: boolean;
  drop?: 'before' | 'after';
  onKey(event: TargetedKeyboardEvent<HTMLDivElement>, card: Card): void;
  onPointer(event: TargetedPointerEvent<HTMLDivElement>, card: Card): void;
  /** Chooses the row for editing with others; none on a board that cannot be changed. */
  onChoose: ((id: string, range: boolean) => void) | undefined;
}

/** One line of the list, placed where the layout says. */
function Line({
  item,
  folded,
  onFold,
  target,
  adding,
  onAdding,
  row,
}: {
  item: Item;
  folded: boolean;
  onFold(): void;
  /** A dragged ticket would land in this line's group. */
  target: boolean;
  adding: boolean;
  onAdding(open: boolean): void;
  row: RowProps | undefined;
}) {
  const style = { top: `${item.top}px`, height: `${item.height}px` };
  switch (item.kind) {
    case 'head':
      return (
        <div
          class={target ? 'backlog-line backlog-head backlog-target' : 'backlog-line backlog-head'}
          style={style}
        >
          <GroupHead group={item.group} folded={folded} onFold={onFold} />
        </div>
      );
    case 'empty':
      return (
        <p
          class={target ? 'backlog-line backlog-none backlog-target' : 'backlog-line backlog-none'}
          style={style}
        >
          {item.group.value === null
            ? 'No tickets outside a sprint.'
            : 'No tickets in this sprint yet.'}
        </p>
      );
    case 'add':
      return (
        <div class="backlog-line backlog-foot" style={style}>
          <QuickAdd group={item.group} open={adding} onOpen={onAdding} />
        </div>
      );
    case 'row':
      return row === undefined ? null : <Row card={item.card} style={style} {...row} />;
  }
}

function GroupHead({ group, folded, onFold }: { group: Group; folded: boolean; onFold(): void }) {
  const { sprint } = group;
  const points = pointsOf(group);
  const dates = sprint === undefined ? undefined : dateSpan(sprint.start, sprint.end);
  return (
    <>
      <h2 class="backlog-title">
        <button type="button" class="backlog-fold" aria-expanded={!folded} onClick={onFold}>
          {folded ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
          {group.value === null ? (
            'No sprint'
          ) : (
            <>
              <span class="backlog-sprint-id">{group.value}</span>
              <span class="backlog-sprint-name">{sprint?.name ?? 'Not on the board'}</span>
            </>
          )}
        </button>
      </h2>
      {sprint === undefined ? null : (
        <span
          class={
            sprint.status === 'active' ? 'backlog-state backlog-state-active' : 'backlog-state'
          }
        >
          {STATE_LABELS[sprint.status] ?? sprint.status}
        </span>
      )}
      {dates === undefined ? null : <span class="backlog-dates">{dates}</span>}
      <span class="backlog-tally">
        {plural(group.cards.length, 'ticket')}
        {points > 0 ? `, ${plural(points, 'point')}` : ''}
        {/* The list is what is left to do; the done ones are counted, not listed. */}
        {group.done > 0 ? `; ${group.done} more done` : ''}
      </span>
      {sprint === undefined ? null : (
        <a
          class="backlog-open"
          href={formatRoute({ view: 'sprint', sprint: sprint.id, params: {} })}
          // The name starts with the words shown, so speaking them finds it.
          aria-label={`Open sprint ${sprint.id}, ${sprint.name}`}
        >
          Open sprint
        </a>
      )}
    </>
  );
}

function Row({
  card,
  style,
  tabbable,
  lifted,
  chosen,
  drop,
  onKey,
  onPointer,
  onChoose,
}: { card: Card; style: Record<string, string> } & RowProps) {
  const { router, ui } = useClara();
  const labels = card.labels.slice(0, SHOWN_LABELS);
  const more = card.labels.length - labels.length;
  const classes = ['backlog-line', 'backlog-row'];
  if (lifted) classes.push('backlog-row-lifted');
  if (chosen) classes.push('backlog-row-chosen');
  if (drop !== undefined) classes.push(`backlog-drop-${drop}`);
  return (
    <div class={classes.join(' ')} style={style} data-row={card.id}>
      {onChoose === undefined ? null : (
        <label class="backlog-pick">
          <input
            type="checkbox"
            class="backlog-check"
            checked={chosen}
            tabIndex={tabbable ? 0 : -1}
            aria-label={`Choose ${card.id}`}
            onClick={(event) => onChoose(card.id, event.shiftKey)}
          />
        </label>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a row holds a title, chips and a mark, and is dragged; a button cannot hold all of it. */}
      <div
        class="backlog-face"
        role="button"
        tabIndex={tabbable ? 0 : -1}
        aria-describedby={`${card.id}-row`}
        data-row-face={card.id}
        onClick={() => router.openTicket(card.id)}
        onKeyDown={(event) => onKey(event, card)}
        onPointerDown={(event) => onPointer(event, card)}
        onFocus={() => {
          ui.focused.value = card.id;
        }}
      >
        <StatusIcon status={card.status} size={14} />
        <span class="backlog-id">{card.id}</span>
        <span class="backlog-name">{card.title}</span>
        <span class="backlog-meta" id={`${card.id}-row`}>
          <Hidden>{statusLabel(card.status)}. </Hidden>
          {labels.map((label) => (
            <Chip key={label}>{label}</Chip>
          ))}
          {more > 0 ? (
            <Chip title={card.labels.slice(SHOWN_LABELS).join(', ')}>+{more}</Chip>
          ) : null}
          <span class="backlog-priority" title={priorityLabel(card.priority)}>
            <PriorityIcon priority={card.priority} size={14} />
            <Hidden>{priorityLabel(card.priority)}. </Hidden>
          </span>
          <span class="backlog-points" title="Points">
            {card.points ?? ''}
            {card.points === undefined ? null : <Hidden> points. </Hidden>}
          </span>
          <span class="backlog-holder">
            {card.assignee === undefined ? null : (
              <>
                <Mark actor={card.assignee} size="sm" />
                <Hidden>Held by {actorName(card.assignee)}.</Hidden>
              </>
            )}
          </span>
        </span>
      </div>
    </div>
  );
}

/**
 * A group's foot: a button that opens a line to type a title in. Enter adds the ticket to the
 * group and leaves the line open for the next; Escape closes it. What is typed outlives the
 * line scrolling away.
 */
function QuickAdd({
  group,
  open,
  onOpen,
}: {
  group: Group;
  open: boolean;
  onOpen(open: boolean): void;
}) {
  const clara = useClara();
  const draft = `add:${group.key}`;
  const [text, setText] = useState(clara.ui.drafts.get(draft) ?? '');
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const was = useRef(open);
  const title = groupTitle(group);

  // Before the browser paints, so not one key typed straight after opening goes elsewhere.
  useLayoutEffect(() => {
    if (open && !was.current) field.current?.focus();
    if (!open && was.current) opener.current?.focus();
    was.current = open;
  }, [open]);

  const keep = (value: string) => {
    setText(value);
    if (value === '') clara.ui.drafts.delete(draft);
    else clara.ui.drafts.set(draft, value);
  };

  const estimateDraft = `${draft}:estimate`;
  const [estimate, setEstimate] = useState<number | undefined>(() => {
    const saved = clara.ui.drafts.get(estimateDraft);
    return saved === undefined ? undefined : Number(saved);
  });
  const [more, setMore] = useState(false);
  const [pendingEstimate, setPendingEstimate] = useState<number>();
  const keepEstimate = (value: number | undefined) => {
    setEstimate(value);
    if (value === undefined) clara.ui.drafts.delete(estimateDraft);
    else clara.ui.drafts.set(estimateDraft, String(value));
  };
  if (!open) {
    return (
      <Button
        ref={opener}
        size="sm"
        kind="quiet"
        class="backlog-add"
        icon={<PlusIcon size={14} />}
        aria-label={`Add a ticket to ${title}`}
        onClick={() => onOpen(true)}
      >
        Add a ticket
      </Button>
    );
  }

  // The line empties at once, ready for the next title, and stays enabled (a disabled field
  // drops the keyboard); a refused title comes back if nothing new was typed meanwhile.
  const send = async () => {
    const value = text.trim();
    if (value === '' || (estimate !== undefined && !validDuration(estimate, 1000000))) return;
    keep('');
    const answer = await clara.store.act<{ ticket: { id: string } }>('ticket.create', {
      title: value,
      ...(estimate !== undefined ? { estimate_minutes: estimate } : {}),
      status: group.value === null ? 'backlog' : 'todo',
      ...(group.value === null ? {} : { sprint: group.value }),
    });
    if (isRefusal(answer)) {
      if ((field.current?.value ?? '') === '') keep(value);
      return;
    }
    if (
      clara.ui.drafts.get(estimateDraft) === (estimate === undefined ? undefined : String(estimate))
    ) {
      keepEstimate(undefined);
    }
    clara.store.say(`Added ${answer.value.ticket.id} to ${title}.`);
  };

  return (
    <>
      <form
        class="backlog-adding"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Button
          kind="quiet"
          size="sm"
          aria-label={estimate === undefined ? 'More fields' : `More fields: ${hm(estimate)}`}
          onPointerDown={(event) => event.currentTarget.focus()}
          onClick={() => {
            setPendingEstimate(estimate);
            setMore(true);
          }}
        >
          {estimate === undefined ? 'More fields' : hm(estimate)}
        </Button>
        <label class="visually-hidden" for={`${group.key}-add`}>
          New ticket in {title}
        </label>
        <input
          ref={field}
          id={`${group.key}-add`}
          class="input input-sm backlog-add-field"
          value={text}
          placeholder="Title, then Enter"
          autoComplete="off"
          onInput={(event) => keep(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              onOpen(false);
            }
          }}
          onBlur={(event) => {
            if (
              text.trim() === '' &&
              estimate === undefined &&
              !event.currentTarget.form?.contains(event.relatedTarget as Node | null)
            )
              onOpen(false);
          }}
        />
        <Button
          size="sm"
          type="submit"
          disabled={
            text.trim() === '' || (estimate !== undefined && !validDuration(estimate, 1000000))
          }
        >
          Add
        </Button>
      </form>
      <Dialog
        open={more}
        title="Time estimate"
        size="sm"
        onClose={() => setMore(false)}
        footer={
          <>
            <Button onClick={() => setMore(false)}>Cancel</Button>
            <Button
              kind="primary"
              disabled={pendingEstimate !== undefined && !validDuration(pendingEstimate, 1000000)}
              onClick={() => {
                keepEstimate(pendingEstimate);
                setMore(false);
              }}
            >
              Done
            </Button>
          </>
        }
      >
        <DurationSelect
          id={`${group.key}-estimate`}
          label="Time estimate"
          value={pendingEstimate}
          onChange={setPendingEstimate}
          max={1000000}
          optional
        />
      </Dialog>
    </>
  );
}
