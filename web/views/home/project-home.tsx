/**
 * A project's home (D-164): the project at a glance. What it is for and how far its work has
 * moved; what waits for the person and which chats are open now; the sprint, or what is up next
 * when none is open; each epic's progress; how this week went; what happened last; and what the
 * second brain holds. Each part links to the page that holds the whole of it.
 *
 * Ticket titles, notes and plan summaries are written by agents and strangers, so they are
 * text, never markup.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Event, PlanSummary } from '../../client/types.js';
import { FlowBar } from '../../components/flow.js';
import { Button } from '../../components/ui.js';
import { CheckIcon, CloseIcon } from '../../icons.js';
import { plural } from '../../lib/format.js';
import { canChange, useClara } from '../../state/context.js';
import { canReadManagerBoard, organizationProject } from '../../state/organization.js';
import { formatRoute } from '../../state/router.js';
import { isRefusal } from '../../state/store.js';
import { Line } from '../activity/line.js';
import { ChatRow, FIRST_WORDS, openFirst } from '../agents/agents.js';
import { useReading } from '../reading.js';
import { shownSprint, sizeText, sprintCards, tallyOf, timeText } from '../sprint/facts.js';
import {
  briefLine,
  daysText,
  epicsOf,
  type FirstStep,
  firstSteps,
  flowOf,
  type LinkedNote,
  mostLinked,
  upNext,
  weekOf,
} from './facts.js';

/** How many epics, tickets up next, events and notes each part shows before its link. */
const EPICS = 6;
const NEXT = 5;
const EVENTS = 6;
const NOTES = 5;

/** The browser's storage, or none where it is blocked. */
function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const HIDDEN_STEPS = 'clara.firstSteps.hidden.';

function stepsHidden(key: string): boolean {
  try {
    return browserStorage()?.getItem(HIDDEN_STEPS + key) === '1';
  } catch {
    return false;
  }
}

function hideSteps(key: string): void {
  try {
    browserStorage()?.setItem(HIDDEN_STEPS + key, '1');
  } catch {
    // Blocked storage: hidden for this visit only.
  }
}

const STEP_WORDS: Record<FirstStep, { title: string; detail: string }> = {
  brief: {
    title: 'Write the brief',
    detail: 'What the project is for, in a few lines. Every agent reads it first.',
  },
  plan: {
    title: 'Plan with Claude',
    detail: 'Ask for epics and tickets from the brief, then say yes to the plan.',
  },
  ticket: { title: 'Add a ticket', detail: 'Or write the first one yourself.' },
  chat: {
    title: 'Start a chat on a ticket',
    detail: 'Open a ticket and press Start: Claude gets the ticket and the brain.',
  },
  review: {
    title: 'Review what comes back',
    detail: 'Read the change, then approve it to done or send it back.',
  },
};

/** The first things to do on a new board, each ticked from the board itself (D-175). */
function FirstStepsList() {
  const clara = useClara();
  const { store, ui } = clara;
  const board = store.board.value;
  const version = board?.version ?? '';
  const key = board?.config.key ?? '';
  const [hidden, setHidden] = useState(() => stepsHidden(key));
  const idea = useReading<{ text: string; exists: boolean }>(
    clara,
    'idea',
    'idea.get',
    {},
    version,
  );
  const plans = useReading<{ plans: PlanSummary[] }>(clara, 'plans', 'plan.list', {}, version);
  if (board === undefined || hidden || idea === undefined || plans === undefined) return null;
  const { steps, show } = firstSteps({
    brief: !isRefusal(idea) && briefLine(idea.text) !== undefined,
    plans: isRefusal(plans) ? 0 : plans.plans.length,
    cards: board.tickets,
    chats: store.chats.value?.chats ?? [],
    hasTicketChat: store.chats.value?.hasTicketChat,
    offersTicketChat: organizationProject() === undefined,
  });
  if (!show) return null;
  const next = steps.find((step) => !step.done)?.key;
  const changes = canChange(clara);
  const action = (step: FirstStep) => {
    const primary = step === next ? 'button-primary' : 'button-secondary';
    const link = (view: 'idea' | 'plan' | 'board' | 'review', words: string) => (
      <a class={`button button-sm ${primary}`} href={formatRoute({ view, params: {} })}>
        {words}
      </a>
    );
    switch (step) {
      case 'brief':
        return link('idea', 'Write it');
      case 'plan':
        return link('plan', 'Open Plan');
      case 'ticket':
        return changes ? (
          <Button
            size="sm"
            kind={step === next ? 'primary' : 'secondary'}
            onClick={() => {
              ui.creating.value = {};
            }}
          >
            New ticket
          </Button>
        ) : null;
      case 'chat':
        return link('board', 'Open the board');
      case 'review':
        return link('review', 'Open Review');
    }
  };
  const count = steps.filter((step) => step.done).length;
  return (
    <section class="ph-steps" aria-labelledby="ph-steps">
      <header class="ph-steps-head">
        <h2 class="ph-heading" id="ph-steps">
          First steps
        </h2>
        <span class="ph-quiet">
          {count} of {steps.length} done
        </span>
        <Button
          size="sm"
          kind="quiet"
          class="ph-steps-hide"
          icon={<CloseIcon />}
          aria-label="Hide the first steps"
          title="Hide the first steps"
          onClick={() => {
            hideSteps(key);
            setHidden(true);
          }}
        />
      </header>
      <ol class="ph-steps-list">
        {steps.map((step) => (
          <li key={step.key} class={step.done ? 'ph-step ph-step-done' : 'ph-step'}>
            <span class="ph-step-mark" aria-hidden="true">
              {step.done ? <CheckIcon /> : null}
            </span>
            <div class="ph-step-words">
              <span class="ph-step-title">
                {STEP_WORDS[step.key].title}
                {step.done ? <span class="visually-hidden"> (done)</span> : null}
              </span>
              {step.done ? null : <span class="ph-quiet">{STEP_WORDS[step.key].detail}</span>}
            </div>
            {step.done ? null : action(step.key)}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Head() {
  const clara = useClara();
  const { store } = clara;
  const board = store.board.value;
  const version = board?.version ?? '';
  const idea = useReading<{ text: string; exists: boolean }>(
    clara,
    'idea',
    'idea.get',
    {},
    version,
  );
  if (board === undefined) return null;
  const line = idea === undefined || isRefusal(idea) ? undefined : briefLine(idea.text);
  const counts = flowOf(board.tickets);
  return (
    <header class="ph-head">
      <div class="ph-name">
        <h2 class="ph-project">{board.config.name}</h2>
        <span class="ph-key">{board.config.key}</span>
      </div>
      {idea === undefined ? null : line === undefined ? (
        <p class="ph-brief ph-quiet">
          No brief yet.{' '}
          {(!organizationProject() || organizationProject()?.admin) && (
            <a href={formatRoute({ view: 'idea', params: {} })}>Write what the project is for</a>
          )}
        </p>
      ) : (
        <p class="ph-brief">
          <a class="ph-brief-link" href={formatRoute({ view: 'idea', params: {} })}>
            {line}
          </a>
        </p>
      )}
      <FlowBar tickets={counts} />
    </header>
  );
}

function Waiting() {
  const { store } = useClara();
  const { asks, questions, blockers, reviews, mentions } = store.needs.value;
  const asking = openFirst(store.chats.value?.chats ?? []).filter(
    (chat) => chat.state === 'waiting',
  ).length;
  const lines = [
    {
      count: asking,
      words: (n: number) => `${plural(n, 'chat')} waiting in ${n === 1 ? 'its' : 'their'} terminal`,
      view: 'agents' as const,
    },
    {
      count: questions.length,
      words: (n: number) => `${plural(n, 'question')} to answer`,
      view: 'needs' as const,
    },
    {
      count: blockers.length,
      words: (n: number) => `${plural(n, 'blocked ticket')} to check`,
      view: 'needs' as const,
    },
    {
      count: reviews.length,
      words: (n: number) => `${plural(n, 'ticket')} to review`,
      view: 'needs' as const,
    },
    {
      count: asks.length,
      words: (n: number) => `${plural(n, 'request')} to allow or refuse`,
      view: 'needs' as const,
    },
    { count: mentions.length, words: (n: number) => plural(n, 'mention'), view: 'needs' as const },
  ].filter((line) => line.count > 0);
  return (
    <section class="ph-part" aria-labelledby="ph-needs">
      <h2 class="ph-heading" id="ph-needs">
        Waiting for you
      </h2>
      {lines.length === 0 ? (
        <p class="ph-quiet">Nothing waits for you.</p>
      ) : (
        <ul class="ph-list">
          {lines.map((line) => (
            <li key={line.words(1)}>
              <a class="ph-link ph-warm" href={formatRoute({ view: line.view, params: {} })}>
                {line.words(line.count)}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Working() {
  const { store } = useClara();
  const all = store.chats.value?.chats ?? [];
  const open = openFirst(all);
  return (
    <section class="ph-part" aria-labelledby="ph-working">
      <h2 class="ph-heading" id="ph-working">
        Working now
      </h2>
      {all.length === 0 ? (
        <p class="ph-quiet">
          No chat has joined yet. In Claude Code, in this project, say “{FIRST_WORDS}”
        </p>
      ) : open.length === 0 ? (
        <p class="ph-quiet">
          No chat is open. Start one from a ticket’s Work block, or see{' '}
          <a href={formatRoute({ view: 'agents', params: {} })}>Agents</a>.
        </p>
      ) : (
        <ul class="chat-list">
          {open.map((chat) => (
            <ChatRow key={chat.id} chat={chat} />
          ))}
        </ul>
      )}
    </section>
  );
}

function TicketLine({ id, title }: { id: string; title: string }) {
  return (
    <li>
      <a class="ph-ticket-link" href={formatRoute({ view: 'home', params: {}, ticket: id })}>
        <span class="ph-id">{id}</span>
        <span class="ph-ticket-title">{title}</span>
      </a>
    </li>
  );
}

/** The open sprint; when none is open, the tickets to pick up next. */
function SprintOrNext() {
  const { store } = useClara();
  const board = store.board.value;
  if (board === undefined) return null;
  const sprint = shownSprint(board.sprints, undefined);
  if (sprint !== undefined && sprint.status !== 'closed') {
    const tally = tallyOf(sprintCards(board.tickets, sprint.id));
    const today = new Date(store.clock.value).toISOString().slice(0, 10);
    return (
      <section class="ph-part" aria-labelledby="ph-sprint">
        <h2 class="ph-heading" id="ph-sprint">
          Sprint
        </h2>
        <p>
          <a class="ph-link" href={formatRoute({ view: 'sprint', params: {} })}>
            {sprint.id} {sprint.name}
          </a>
        </p>
        <p class="ph-quiet">
          <span class="ph-when">{timeText(sprint, today)}.</span> {tally.done} of{' '}
          {sizeText(tally.tickets, tally.points)} done.
        </p>
      </section>
    );
  }
  const next = upNext(board.tickets, NEXT);
  return (
    <section class="ph-part" aria-labelledby="ph-next">
      <h2 class="ph-heading" id="ph-next">
        Up next
      </h2>
      {next.length === 0 ? (
        <p class="ph-quiet">Nothing is to do. Plan the next work in the backlog.</p>
      ) : (
        <ul class="ph-tickets">
          {next.map((card) => (
            <TicketLine key={card.id} id={card.id} title={card.title} />
          ))}
        </ul>
      )}
      <p class="ph-more">
        <a href={formatRoute({ view: 'backlog', params: {} })}>Plan a sprint in the backlog</a>
      </p>
    </section>
  );
}

function Epics() {
  const { store } = useClara();
  const board = store.board.value;
  if (board === undefined) return null;
  const epics = epicsOf(board.tickets);
  if (epics.length === 0) return null;
  return (
    <section class="ph-part" aria-labelledby="ph-epics">
      <h2 class="ph-heading" id="ph-epics">
        Epics <span class="ph-count">{epics.length}</span>
      </h2>
      <ul class="ph-epics">
        {epics.slice(0, EPICS).map((epic) => {
          const share = epic.total === 0 ? 0 : epic.done / epic.total;
          return (
            <li key={epic.id} class="ph-epic">
              <a
                class="ph-epic-link"
                href={formatRoute({ view: 'backlog', params: { q: `epic:${epic.id}` } })}
              >
                <span class="ph-id">{epic.id}</span>
                <span class="ph-epic-title">{epic.title}</span>
                <span class="ph-epic-tally">
                  {epic.total === 0 ? 'No tickets yet' : `${epic.done} of ${epic.total} done`}
                </span>
              </a>
              {/* The tally beside it says the same in words, so the bar is only drawn. */}
              <span class="ph-meter" aria-hidden="true">
                <span class="ph-meter-fill" style={{ width: `${Math.round(share * 100)}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
      {epics.length > EPICS ? (
        <p class="ph-more">
          <a href={formatRoute({ view: 'backlog', params: {} })}>
            {plural(epics.length - EPICS, 'more epic')} in the backlog
          </a>
        </p>
      ) : null}
    </section>
  );
}

function ThisWeek() {
  const { store } = useClara();
  const board = store.board.value;
  if (board === undefined) return null;
  const week = weekOf(board.tickets, store.clock.value);
  const change = week.done - week.before;
  return (
    <section class="ph-part" aria-labelledby="ph-week">
      <h2 class="ph-heading" id="ph-week">
        This week
      </h2>
      <dl class="ph-figures">
        <div class="ph-figure">
          <dt>Done</dt>
          <dd>
            <span class="ph-number">{week.done}</span>
            <span class="ph-quiet">
              {week.before === 0 && week.done === 0
                ? 'none the week before either'
                : change === 0
                  ? 'as many as the week before'
                  : `${Math.abs(change)} ${change > 0 ? 'more' : 'fewer'} than the week before`}
            </span>
          </dd>
        </div>
        <div class="ph-figure">
          <dt>In progress</dt>
          <dd>
            <span class="ph-number">{week.working}</span>
          </dd>
        </div>
        <div class="ph-figure">
          <dt>Start to done</dt>
          <dd>
            {week.cycleDays === undefined ? (
              <span class="ph-quiet">Nothing finished in the last 30 days</span>
            ) : (
              <>
                <span class="ph-number">{daysText(week.cycleDays)}</span>
                <span class="ph-quiet">the middle of the last 30 days</span>
              </>
            )}
          </dd>
        </div>
      </dl>
      <p class="ph-more">
        <a href={formatRoute({ view: 'insights', params: {} })}>See the insights</a>
      </p>
    </section>
  );
}

function Recent() {
  const clara = useClara();
  const { store } = clara;
  const version = store.board.value?.version ?? '';
  const feed = useReading<{ events: Event[] }>(
    clara,
    'recent',
    'activity.list',
    { limit: EVENTS },
    version,
  );
  const events = feed === undefined || isRefusal(feed) ? [] : feed.events;
  return (
    <section class="ph-part" aria-labelledby="ph-recent">
      <h2 class="ph-heading" id="ph-recent">
        Recent activity
      </h2>
      {feed === undefined ? null : events.length === 0 ? (
        <p class="ph-quiet">Nothing has happened yet.</p>
      ) : (
        <ol class="activity-list ph-activity">
          {events.map((event) => (
            <Line
              key={event.id}
              event={event}
              title={
                event.ticket === undefined ? undefined : store.byId.value.get(event.ticket)?.title
              }
            />
          ))}
        </ol>
      )}
      <p class="ph-more">
        <a href={formatRoute({ view: 'activity', params: {} })}>See all the activity</a>
      </p>
    </section>
  );
}

function Brain() {
  const clara = useClara();
  const version = clara.store.board.value?.version ?? '';
  const map = useReading<{ notes: LinkedNote[] }>(clara, 'map', 'brain.map', {}, version);
  const lint = useReading<{ total: number }>(clara, 'lint', 'brain.lint', { limit: 1 }, version);
  const notes = map === undefined || isRefusal(map) ? undefined : map.notes;
  const top = notes === undefined ? [] : mostLinked(notes, NOTES);
  const findings = lint === undefined || isRefusal(lint) ? undefined : lint.total;
  return (
    <section class="ph-part" aria-labelledby="ph-brain">
      <h2 class="ph-heading" id="ph-brain">
        From the brain
      </h2>
      {notes === undefined ? null : (
        <>
          <p class="ph-quiet">
            {plural(notes.length, 'note')}
            {findings === undefined || findings === 0
              ? ', nothing to tidy.'
              : `, ${plural(findings, 'thing')} to tidy.`}
          </p>
          {top.length === 0 ? null : (
            <ul class="ph-notes" aria-label="Most linked notes">
              {top.map((note) => (
                <li key={note.path}>
                  <a
                    class="ph-note"
                    href={formatRoute({ view: 'brain', params: { note: note.path } })}
                  >
                    <span class={`brain-dot brain-kind-${note.kind}`} aria-hidden="true" />
                    <span class="ph-note-title">{note.title}</span>
                    <span class="ph-quiet">{plural(note.count, 'link')}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p class="ph-more">
        <a href={formatRoute({ view: 'brain', params: {} })}>Open the brain</a>
      </p>
    </section>
  );
}

function PlanNotice() {
  const { store } = useClara();
  const version = store.board.value?.version ?? '';
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  useEffect(() => {
    let live = true;
    void store.read<{ plans: PlanSummary[] }>('plan.list', { status: 'review' }).then((answer) => {
      if (live) setPlans(isRefusal(answer) ? [] : answer.plans);
    });
    return () => {
      live = false;
    };
  }, [store, version]);
  const plan = plans[0];
  if (plan === undefined) return null;
  return (
    <div class="ph-plan" role="status">
      <p>
        <strong>A plan waits for your yes.</strong> {plan.summary}
      </p>
      <p class="ph-quiet">
        {plural(plan.epics, 'epic')}, {plural(plan.stories, 'story', 'stories')}
        {plan.changes === 0 ? '' : `, ${plural(plan.changes, 'change')}`}.
      </p>
      <a
        class="button button-primary button-sm"
        href={formatRoute({ view: 'plan', params: { plan: plan.id } })}
      >
        Review the plan
      </a>
    </div>
  );
}

export function ProjectHome() {
  return (
    <div class="ph">
      {(!organizationProject() || organizationProject()?.canManage) && <PlanNotice />}
      <Head />
      {(!organizationProject() || organizationProject()?.admin) && <FirstStepsList />}
      <div class="ph-columns">
        <div class="ph-main">
          <div class="ph-pair">
            {canReadManagerBoard() && <Waiting />}
            <Working />
          </div>
          <SprintOrNext />
          <Epics />
        </div>
        <div class="ph-side">
          <ThisWeek />
          {canReadManagerBoard() && <Brain />}
          <Recent />
        </div>
      </div>
    </div>
  );
}
