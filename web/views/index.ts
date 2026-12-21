/**
 * The views this build has (web/views/registry.ts says what an entry holds). A view joins this
 * list once it is built and tested; until then the sidebar, the palette and `g` do not offer it.
 */

import { lazy } from '../components/lazy.js';
import {
  ActivityIcon,
  BacklogIcon,
  BoardIcon,
  BrainIcon,
  DocsIcon,
  GraphIcon,
  HomeIcon,
  IdeaIcon,
  InsightsIcon,
  NeedsIcon,
  ReviewIcon,
  RunsIcon,
  SettingsIcon,
  SprintIcon,
} from '../icons.js';
import { BacklogView } from './backlog/backlog.js';
import { BoardView } from './board/board.js';
import { NeedsView } from './needs/needs.js';
import type { ViewEntry } from './registry.js';

const TimeView = lazy(() => import('./time/time.js').then((m) => m.TimeView));
/** Fetched the first time it is shown: its charts are not needed to work the board. */
const InsightsView = lazy(() => import('./insights/insights.js').then((m) => m.InsightsView));
/** Fetched the first time it is shown, with the layout it draws by. */
const GraphView = lazy(() => import('./graph/graph.js').then((m) => m.GraphView));
/** Fetched the first time it is shown: a project's home, or the workspace's. */
const HomeView = lazy(() => import('./home/home.js').then((m) => m.HomeView));
/** Fetched the first time it is shown: reading notes is not needed to work the board. */
const DocsView = lazy(() => import('./docs/docs.js').then((m) => m.DocsView));

/** Fetched the first time it is shown, like every page that is not the board's own. */
const SprintView = lazy(() => import('./sprint/sprint.js').then((m) => m.SprintView));
const ReviewView = lazy(() => import('./review/review.js').then((m) => m.ReviewView));
const AgentsView = lazy(() => import('./agents/agents.js').then((m) => m.AgentsView));
const ActivityView = lazy(() => import('./activity/activity.js').then((m) => m.ActivityView));
const ProjectView = lazy(() => import('./project/project.js').then((m) => m.ProjectView));
const IdeaView = lazy(() => import('./idea/idea.js').then((m) => m.IdeaView));
const PlanView = lazy(() => import('./plan/plan-page.js').then((m) => m.PlanView));
/** Fetched the first time it is shown: the graph of every note, the tree and the editor. */
const BrainView = lazy(() => import('./brain/brain.js').then((m) => m.BrainView));
/** Fetched the first time it is shown: every Clara project on this machine. */
const ProjectsView = lazy(() => import('./projects/projects.js').then((m) => m.ProjectsView));
const SettingsView = lazy(() => import('./settings/settings.js').then((m) => m.SettingsView));

/**
 * The sidebar, in order (D-164). Graph is a way of looking at the Board, the editor and the
 * plan are pages of the project, and notes are its second tab: each keeps its own address and
 * a place in the palette, and the sidebar marks the entry it belongs `under`.
 */
export const BUILT_VIEWS: readonly ViewEntry[] = [
  {
    name: 'home',
    title: 'Home',
    icon: HomeIcon,
    component: HomeView,
    filter: false,
    listed: true,
  },
  {
    name: 'board',
    title: 'Board',
    icon: BoardIcon,
    component: BoardView,
    filter: true,
    listed: true,
  },
  {
    name: 'backlog',
    title: 'Backlog',
    icon: BacklogIcon,
    component: BacklogView,
    filter: true,
    listed: true,
  },
  {
    name: 'sprint',
    title: 'Sprint',
    icon: SprintIcon,
    component: SprintView,
    filter: false,
    listed: true,
  },
  {
    name: 'agents',
    title: 'Agents',
    icon: RunsIcon,
    component: AgentsView,
    filter: false,
    listed: true,
  },
  {
    name: 'review',
    title: 'Review',
    icon: ReviewIcon,
    component: ReviewView,
    filter: false,
    listed: true,
  },
  {
    name: 'insights',
    title: 'Insights',
    icon: InsightsIcon,
    component: InsightsView,
    filter: false,
    listed: true,
  },
  {
    name: 'time',
    title: 'Time tracking',
    icon: ActivityIcon,
    component: TimeView,
    filter: false,
    listed: true,
  },
  {
    name: 'project',
    title: 'Project',
    icon: IdeaIcon,
    component: ProjectView,
    filter: false,
    listed: true,
  },
  {
    name: 'brain',
    title: 'Brain',
    icon: BrainIcon,
    component: BrainView,
    filter: false,
    listed: true,
  },
  {
    name: 'activity',
    title: 'Activity',
    icon: ActivityIcon,
    component: ActivityView,
    filter: false,
    listed: true,
  },
  {
    name: 'settings',
    title: 'Settings',
    icon: SettingsIcon,
    component: SettingsView,
    filter: false,
    listed: true,
  },
  {
    name: 'graph',
    title: 'Graph',
    icon: GraphIcon,
    component: GraphView,
    filter: false,
    listed: false,
    under: 'board',
  },
  {
    name: 'idea',
    title: 'Edit the brief',
    icon: IdeaIcon,
    component: IdeaView,
    filter: false,
    listed: false,
    under: 'project',
  },
  {
    name: 'docs',
    title: 'Notes',
    icon: DocsIcon,
    component: ProjectView,
    filter: false,
    listed: false,
    under: 'project',
  },
  {
    name: 'plan',
    title: 'Plan',
    icon: IdeaIcon,
    component: PlanView,
    filter: false,
    listed: false,
    under: 'project',
  },
  {
    name: 'projects',
    title: 'All projects',
    icon: HomeIcon,
    component: ProjectsView,
    filter: false,
    listed: false,
    machine: true,
  },
  {
    name: 'needs',
    title: 'Needs you',
    icon: NeedsIcon,
    component: NeedsView,
    filter: false,
    listed: false,
  },
];

/**
 * The views a snapshot of the board can show (D-132). The rest need a server or someone on
 * the board: review reads a branch's changes, agents and the project read what only a server keeps,
 * settings changes the board, and what needs you is asked for the person signed in.
 */
export const SNAPSHOT_VIEWS: readonly ViewEntry[] = BUILT_VIEWS.filter((view) =>
  ['board', 'backlog', 'sprint', 'graph', 'activity', 'docs', 'insights', 'time'].includes(
    view.name,
  ),
).map((view) =>
  // A snapshot keeps no brief, so its notes stand alone in the sidebar as Docs.
  view.name === 'docs' ? { ...view, title: 'Docs', component: DocsView, listed: true } : view,
);
