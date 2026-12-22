/**
 * What the web app needs from Clara, whoever answers: the local server over HTTP today
 * (`http.ts`), and later the library itself in a page that has the board in hand (C4.10).
 * Views never fetch; they go through a client, so they run the same under either.
 */
import type { z } from 'zod';
import type { BoardValue as CoreBoard, Patch } from '../../library/model/patch.js';
import type { ChatAgent, Event } from '../../library/model/types.js';
import type { ticketChanges, ticketReview } from '../../library/ops/context.js';
import type { PlanApplied, PlanShown, PlanSummary } from '../../library/ops/plan.js';
import type { runGet, runList } from '../../library/ops/run-reads.js';
import type { ticketGet } from '../../library/ops/tickets.js';

export type { Event, Patch };
/** Full authenticated organization browser snapshots carry current, presentation-only labels. */
export type BoardValue = CoreBoard & {
  assigneeLabels?: Record<string, { display: string; login: string }>;
};
export type Card = BoardValue['tickets'][number];
/** One ticket as `ticket.get` gives it: the whole ticket, its text, and what it waits on. */
export type TicketDetail = z.output<typeof ticketGet.output>;
export type Sprint = BoardValue['sprints'][number];
export type Config = BoardValue['config'];
/** The runs on the machine serving the page, as `run.list` gives them (D8). */
export type Runs = z.output<typeof runList.output>;
export type Run = Runs['runs'][number];
/** A permission an agent waits on a person for (D-102). */
export type Ask = Runs['waiting'][number];
/** One run and a page of what its agent did, as `run.get` gives it. */
export type RunPage = z.output<typeof runGet.output>;
export type RunLogLine = RunPage['events'][number];
/** What a reviewer reads about a ticket handed in (D9). */
export type ReviewRoom = z.output<typeof ticketReview.output>;
/** What a ticket's branch changes, from the checkout the page is served from. */
export type Changes = z.output<typeof ticketChanges.output>;
/** A plan kept on the machine serving the page (D10), as `plan.show` and `plan.edit` give it. */
export type { PlanApplied, PlanShown, PlanSummary };
export type Plan = PlanShown['plan'];
export type PlanEpic = Plan['epics'][number];
export type PlanStory = Plan['stories'][number];
export type PlanChange = Plan['changes'][number];
export type PlanObsolete = Plan['obsolete'][number];

/**
 * What `clara serve` did with work a person approved (D-115), as the server adds it to
 * `ticket.approve`'s answer; the hosted app, with no checkout to land in, adds nothing.
 */
export type Landed =
  | { how: 'none'; why: string; expected: boolean }
  | { how: 'pr'; branch: string; url: string; existed: boolean; left?: string }
  | { how: 'merge'; branch: string; base: string; commit: string; deleted: boolean; left?: string }
  | { how: 'pr-merge'; url: string; number: number }
  | {
      how: 'epic';
      branch: string;
      epic: string;
      target: string;
      commit: string;
      deleted: boolean;
      pushed: boolean;
      landed?: Landed;
      left?: string;
    };

/** What gh last said about a ticket's pull request, as `pr.list` gives it (D-162). */
export interface KnownPullRequest {
  ticket: string;
  ref: string;
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  checks: 'none' | 'passing' | 'pending' | 'failing';
  /** Each of GitHub's checks by name, failed first. */
  named?: { name: string; result: 'passing' | 'pending' | 'failing' }[];
  head?: string;
  merged_by?: string;
  merged_at?: string;
  read: string;
}

/** A chat on this machine, as `session.list` gives it (D-158, D-169). */
export interface Chat {
  id: string;
  role: 'ticket' | 'board';
  ticket?: string;
  /** The agent it opened on; absent for Claude Code. */
  agent?: ChatAgent;
  actor: string;
  model?: string;
  effort?: string;
  claude_session?: string;
  cwd: string;
  branch?: string;
  state: 'working' | 'waiting' | 'ended';
  started: string;
  seen: string;
  ended?: string;
  last?: string;
  calls: number;
  exit_code?: number;
  /** The tokens it used by model, as Claude Code's transcript reported them (D-176). */
  tokens?: Record<
    string,
    { input: number; output: number; cache_read: number; cache_write: number }
  >;
  /** The seconds it waited for the person, in all. */
  waited_s?: number;
  /** True while the process that keeps it open is running. */
  live: boolean;
}

/** The chats on this machine, as `session.list` gives them. */
export interface Chats {
  chats: Chat[];
  hasTicketChat?: boolean;
  live: number;
  waiting: number;
}

/** What an operation answered, as `POST /api/ops/<name>` gives it (docs/REST.md). */
export interface Answer<T> {
  value: T;
  version: string;
  changed: boolean;
  /** The ids of the events the call recorded, in order. The first names the change for undo. */
  events: string[];
  warnings: string[];
}

/** A refusal, from a rule of the board or from the server, with Clara's hint. */
export class CallError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CallError';
  }
}

/** The board cannot be read: a file is broken, or the folder is gone. */
export interface BoardProblem {
  code: string;
  message: string;
  hint: string;
}

/**
 * Where the page stands with the board: still connecting, following it live, cut off and
 * trying again, turned away because the key is not this server's, or showing a snapshot that
 * never changes (D-132).
 */
export type Connection = 'connecting' | 'live' | 'offline' | 'locked' | 'snapshot';

export interface Follower {
  board(board: BoardValue): void;
  patch(patch: Patch): void;
  problem(problem: BoardProblem): void;
  connection(state: Connection): void;
}

export interface Following {
  /** Opens the stream again, to start from a whole board. */
  reconnect(): void;
  close(): void;
}

export interface Session {
  actor: string;
  version: string;
  /** Set when the board is `clara demo`'s: what the page says about it on every screen. */
  simulation?: string;
  /** Set on the hosted board: the repository it lives in, and whether this browser signed in. */
  account?: Account;
  /** Set when the board is one project of a workspace (D13, 2): the workspace's name. */
  workspace?: string;
  /** Set by `clara serve`: the page can list every Clara project on this machine (D-166). */
  projects?: boolean;
  /** Set by `clara serve`: the board's folder on this machine, for Open in Obsidian. */
  folder?: string;
}

/** One ticket on the workspace's home. Text from the board, so shown as plain text. */
export interface HomeItem {
  id: string;
  title: string;
  assignee: string | null;
  question?: string;
  why?: 'blocked' | 'review' | 'mention';
}

export interface HomeProject {
  key: string;
  name: string;
  /** The project of the board this page shows. */
  current: boolean;
  in_progress: HomeItem[];
  blocked: HomeItem[];
  needs_you: HomeItem[];
  problem?: { code: string; message: string; hint: string };
}

/** Every project of the workspace, as `GET /api/home` answers it. */
export interface Home {
  workspace: { name: string; dir: string };
  projects: HomeProject[];
}

/** One Clara project on this machine, as `GET /api/projects` answers it (D-166). */
export interface ProjectCard {
  board: string;
  root: string;
  /** When a command last read the board, as an ISO time. */
  used: string;
  key: string;
  name: string;
  tickets: Record<'backlog' | 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done', number>;
  sprint?: string;
  needs_you: number;
  /** The board this page shows. */
  here: boolean;
  problem?: { code: string; message: string; hint: string };
}

export interface Account {
  hostedWorkspace?: boolean;
  archived?: boolean;
  repo?: string;
  signedIn: boolean;
  /** `false` when GitHub gives the signed-in account read access to the repository only. */
  canChange?: false;
}

export interface ClaraClient {
  session(): Promise<Session>;
  call<T>(name: string, input?: Record<string, unknown>): Promise<Answer<T>>;
  follow(follower: Follower): Following;
  /** Every project of the workspace; only a served board in a workspace has it. */
  home?(): Promise<Home>;
  /** Every Clara project on this machine, and opening one; only `clara serve` has them. */
  projects?(): Promise<ProjectCard[]>;
  openProject?(board: string): Promise<{ link: string }>;
  /**
   * An address the page can show an attachment from (`attachments/GEN-12/shot.png`), fetched
   * with the key; only a served board has its attachments.
   */
  attachment?(path: string): Promise<string>;
}
