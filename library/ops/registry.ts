/**
 * Every operation, in one list (C4.1). The CLI, the MCP server, the REST API, the SDK and
 * the reference docs are all generated from it, and a test checks each door against it.
 */

import { activityInbox, activityList, activityUndo } from './activity.js';
import { runAnswer, runAsk } from './asks.js';
import { attachmentAdd } from './attachments.js';
import { boardGet } from './board.js';
import {
  brainCapture,
  brainDelete,
  brainIndex,
  brainInit,
  brainLint,
  brainMap,
  brainPull,
  brainRead,
  brainRename,
  brainSearch,
  brainWrite,
} from './brain.js';
import { sessionBegin, sessionEnd, sessionList, sessionOpen } from './chats.js';
import { ideaGet, ideaUpdate, ticketChanges, ticketContext, ticketReview } from './context.js';
import type { Door, Operation } from './define.js';
import { doctorCheck, doctorFix } from './doctor.js';
import { boardImport } from './import.js';
import {
  boardAt,
  insightsFlow,
  insightsForecast,
  insightsScorecard,
  insightsWork,
} from './insights.js';
import {
  knowledgeAccept,
  knowledgeGet,
  knowledgeList,
  knowledgePage,
  knowledgePages,
  knowledgePropose,
  knowledgeReject,
} from './knowledge.js';
import { planApply, planDiscard, planEdit, planList, planPropose, planShow } from './plan.js';
import {
  configGet,
  configSet,
  projectInit,
  projectMigrate,
  projectShow,
  projectStandup,
  viewDelete,
  viewList,
  viewSave,
} from './project.js';
import { prList, ticketMerged } from './prs.js';
import { routineList, routineRun } from './routines.js';
import { runGet, runList, runStop } from './run-reads.js';
import { runFinish, runStart } from './runs.js';
import { boardScan } from './scan.js';
import {
  releaseCreate,
  releaseList,
  releaseShip,
  sprintBurndown,
  sprintClose,
  sprintCreate,
  sprintList,
  sprintShow,
  sprintStart,
  sprintUpdate,
} from './sprints.js';
import { syncApply } from './sync.js';
import { templateList } from './templates.js';
import {
  ticketArchive,
  ticketAssign,
  ticketCreate,
  ticketGet,
  ticketLink,
  ticketList,
  ticketNext,
  ticketRank,
  ticketRestore,
  ticketUnlink,
  ticketUpdate,
} from './tickets.js';
import { TIME_OPERATIONS } from './time.js';
import {
  ticketAnswer,
  ticketApprove,
  ticketBlock,
  ticketCheckpoint,
  ticketClaim,
  ticketComment,
  ticketComplete,
  ticketMove,
  ticketReject,
  ticketRelease,
  ticketRequestChanges,
  verifyRecord,
} from './workflow.js';

/** An operation of any input and output type. */
export type AnyOperation = Operation<unknown, unknown>;

export const OPERATIONS: readonly AnyOperation[] = [
  ...TIME_OPERATIONS,
  projectInit,
  projectShow,
  projectStandup,
  projectMigrate,
  ideaGet,
  ideaUpdate,
  boardGet,
  boardAt,
  configGet,
  configSet,
  ticketCreate,
  ticketGet,
  ticketContext,
  ticketReview,
  ticketChanges,
  ticketList,
  ticketNext,
  ticketUpdate,
  ticketAssign,
  ticketMove,
  ticketClaim,
  ticketRelease,
  ticketBlock,
  ticketAnswer,
  ticketComment,
  attachmentAdd,
  ticketCheckpoint,
  ticketComplete,
  verifyRecord,
  ticketApprove,
  ticketMerged,
  ticketRequestChanges,
  ticketReject,
  syncApply,
  runStart,
  runFinish,
  runAsk,
  runAnswer,
  runList,
  runGet,
  runStop,
  sessionList,
  sessionOpen,
  sessionBegin,
  sessionEnd,
  prList,
  ticketLink,
  ticketUnlink,
  ticketRank,
  ticketArchive,
  ticketRestore,
  sprintCreate,
  sprintUpdate,
  sprintStart,
  sprintClose,
  sprintList,
  sprintShow,
  sprintBurndown,
  releaseCreate,
  releaseShip,
  releaseList,
  routineList,
  routineRun,
  boardImport,
  insightsFlow,
  insightsForecast,
  insightsScorecard,
  insightsWork,
  knowledgeList,
  knowledgeGet,
  knowledgePropose,
  knowledgeAccept,
  knowledgeReject,
  knowledgePages,
  knowledgePage,
  brainMap,
  brainRead,
  brainSearch,
  brainWrite,
  brainInit,
  brainLint,
  brainIndex,
  brainPull,
  brainCapture,
  brainRename,
  brainDelete,
  planPropose,
  planList,
  planShow,
  planEdit,
  planApply,
  planDiscard,
  boardScan,
  viewList,
  viewSave,
  viewDelete,
  templateList,
  activityList,
  activityUndo,
  activityInbox,
  doctorCheck,
  doctorFix,
];

const BY_NAME = new Map(OPERATIONS.map((operation) => [operation.name, operation]));

/** The operation with this name, or undefined. */
export function findOperation(name: string): AnyOperation | undefined {
  return BY_NAME.get(name);
}

/** The operations a door offers, in registry order. */
export function operationsFor(door: Door): AnyOperation[] {
  return OPERATIONS.filter((operation) => operation.doors.includes(door));
}
