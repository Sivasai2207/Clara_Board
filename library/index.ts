/**
 * Clara's library: everything Clara knows, with no UI and no argument parsing.
 * This file is the public API and a semver contract. `test/fixtures/api/clara.txt` lists
 * every name it exports and `test/unit/core/public-api.test.ts` holds it to that list, so
 * nothing joins or leaves the API by accident.
 *
 * Most callers need three things: a storage, an environment and `execute`.
 *
 *   import { execute, memoryStorage, systemEnv, ticketCreate } from 'clara-ipm';
 *   const session = { storage: memoryStorage(), env: systemEnv() };
 *   const { value } = await execute(ticketCreate, session, 'sherwin', { title: 'Email links' });
 *
 * Every change to a board goes through an operation, so the rules, the activity log and
 * the commit happen the same way from the CLI, the MCP server, the web board and here.
 * Import `clara-ipm/node` for the storage that reads and writes a `.clara` folder on disk.
 */

export type { SearchHit, VaultKind, VaultNote } from './brain/vault.js';
export { buildVault, VAULT_FOLDERS, VAULT_KINDS } from './brain/vault.js';
// Context for agents: the working agreement, and board text fenced as information.
export { agreementMarkdown, WORKING_AGREEMENT } from './context/agreement.js';
export { fence } from './context/fence.js';
export type { TicketFacts, TicketView } from './context/render.js';
export {
  contextMarkdown,
  oneLine,
  ticketHeader,
  ticketLine,
  ticketLines,
  ticketMarkdown,
} from './context/render.js';
// The doctor: what `doctor.check` reports.
export type { Finding, FindingCode } from './doctor/checks.js';
export { FINDING_CODES } from './doctor/checks.js';
// The environment: clock, ids and randomness, fixed in tests.
export type { Clock, Env, FixedEnv, IdGen, Random } from './env.js';
export {
  createIdGen,
  cryptoRandom,
  fixedEnv,
  isoDate,
  isoSeconds,
  seededRandom,
  systemEnv,
} from './env.js';
// Errors: every refusal has a code, a message and a hint.
export type { ErrorCode, ErrorJson, ErrorKind } from './errors.js';
export {
  ClaraError,
  closest,
  ERROR_CODES,
  fail,
  isClaraError,
  kindOf,
  toClaraError,
} from './errors.js';
// The file format: reading and writing each kind of file in `.clara`.
export {
  addCriteria,
  CRITERIA_TITLE,
  getSection,
  HANDOFF_TITLE,
  parseCriteria,
  setCriteria,
  setSection,
} from './format/body.js';
export { parseConfig, parseView, serializeConfig, serializeView } from './format/config.js';
export type { LogProblem, ParsedLog } from './format/events.js';
export { logPathFor, parseLog, serializeEvent, sortEvents } from './format/events.js';
export type { BoardFiles, MigrationStep } from './format/migrate.js';
export { applyMigration, MIGRATIONS, planMigration } from './format/migrate.js';
export {
  ACTIVITY_DIR,
  AGENTS_DIR,
  ARCHIVE_DIR,
  agentPath,
  archivePath,
  CONFIG_PATH,
  CONVENTIONS_PATH,
  DECISIONS_DIR,
  IDEA_PATH,
  noteDir,
  notePath,
  PLAYBOOKS_DIR,
  RELEASES_DIR,
  releasePath,
  SPRINTS_DIR,
  sprintPath,
  TEMPLATES_DIR,
  TICKETS_DIR,
  templatePath,
  ticketPath,
  VIEWS_DIR,
  viewPath,
} from './format/paths.js';
export {
  parseAgent,
  parseNote,
  parseRelease,
  parseSprint,
  serializeAgent,
  serializeNote,
  serializeRelease,
  serializeSprint,
} from './format/records.js';
export { parseTemplate, serializeTemplate } from './format/template.js';
export { parseTicket, serializeTicket } from './format/ticket.js';
// The activity log and replay.
export type { LoadedLog } from './log/log.js';
export { effectiveEvents, highestAllocated, loadLog } from './log/log.js';
export type { ReplayedTicket, ReplayMismatch } from './log/replay.js';
export { compareWithReplay, eventsUntil, replay } from './log/replay.js';
// The model: what a board holds.
export type { Board, TicketLookup } from './model/board.js';
export { activeSprintOf, lookupIn } from './model/board.js';
export type { BranchChanges, RepoReader } from './model/changes.js';
export { defaultConfig } from './model/defaults.js';
export {
  formatActor,
  isAgentActor,
  isAgentName,
  isPersonName,
  isSprintId,
  isTicketId,
  isValidKey,
  normalizeSprintId,
  normalizeTicketId,
  parseActor,
  SYSTEM,
  slugify,
  splitTicketId,
  ticketId,
  ticketNumber,
  tryParseActor,
} from './model/ids.js';
export {
  applyPatch,
  BOARD_PARTS,
  type BoardValue,
  compareCards,
  diffBoards,
  isEmptyPatch,
  type Patch,
} from './model/patch.js';
export type {
  Plan,
  PlanBoard,
  PlanChange,
  PlanContent,
  PlanEpic,
  PlanObsolete,
  PlanStatus,
  PlanStory,
} from './model/plan.js';
export {
  PLAN_LIMITS,
  PLAN_STATUSES,
  planContentShape,
  planProblems,
  planSchema,
  STORY_TYPES,
  storyOrder,
} from './model/plan.js';
export { jsonSchemas } from './model/schemas.js';
export type {
  Actor,
  ActorKind,
  AgentProfile,
  Automations,
  Check,
  ConductorConfig,
  Config,
  Criterion,
  Event,
  EventKind,
  Extra,
  FileProblem,
  Note,
  NoteKind,
  NoteStatus,
  NotifyFormat,
  NotifyTarget,
  OnApprove,
  PermissionProfile,
  Priority,
  Release,
  ReleaseStatus,
  ReviewConfig,
  ReviewMode,
  Route,
  Routine,
  Runtime,
  Sprint,
  SprintCommitment,
  SprintResult,
  SprintStatus,
  Status,
  Ticket,
  TicketLinks,
  TicketTemplate,
  TicketType,
  View,
} from './model/types.js';
export {
  EVENT_KINDS,
  NOTE_KINDS,
  NOTE_STATUSES,
  NOTIFY_FORMATS,
  ON_APPROVE,
  PERMISSION_PROFILES,
  PRIORITIES,
  RELEASE_STATUSES,
  REVIEW_MODES,
  RUNTIMES,
  SPRINT_STATUSES,
  STATUSES,
  TICKET_TYPES,
} from './model/types.js';
// Operations: every change to a board, and every read the tools share.
export { activityInbox, activityList, activityUndo } from './ops/activity.js';
export { runAnswer, runAsk } from './ops/asks.js';
export { attachmentAdd } from './ops/attachments.js';
export { boardGet, type Card, cardOf } from './ops/board.js';
export {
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
} from './ops/brain.js';
export { sessionBegin, sessionEnd, sessionList, sessionOpen } from './ops/chats.js';
export type { ContextPack } from './ops/context.js';
export {
  DEFAULT_CONTEXT_BUDGET,
  ideaGet,
  ideaUpdate,
  type TicketReview,
  ticketChanges,
  ticketContext,
  ticketReview,
} from './ops/context.js';
export type { Door, Operation } from './ops/define.js';
export { DOORS } from './ops/define.js';
export { doctorCheck, doctorFix } from './ops/doctor.js';
export type { Result, Session } from './ops/engine.js';
export { execute } from './ops/engine.js';
export { boardImport, importOrigin } from './ops/import.js';
export {
  boardAt,
  insightsFlow,
  insightsForecast,
  insightsScorecard,
  insightsWork,
} from './ops/insights.js';
export {
  knowledgeAccept,
  knowledgeGet,
  knowledgeList,
  knowledgePage,
  knowledgePages,
  knowledgePropose,
  knowledgeReject,
} from './ops/knowledge.js';
export type { BoardCache } from './ops/load.js';
export { createBoardCache, loadBoard } from './ops/load.js';
export type { PlanApplied, PlanShown, PlanStore, PlanSummary } from './ops/plan.js';
export {
  planApply,
  planBoard,
  planDiscard,
  planEdit,
  planList,
  planPropose,
  planShow,
  planStore,
} from './ops/plan.js';
export {
  configGet,
  configSet,
  projectInit,
  projectMigrate,
  projectShow,
  projectStandup,
  viewDelete,
  viewList,
  viewSave,
} from './ops/project.js';
export { prList, ticketMerged } from './ops/prs.js';
export type { AnyOperation } from './ops/registry.js';
export { findOperation, OPERATIONS, operationsFor } from './ops/registry.js';
export { routineList, routineRun } from './ops/routines.js';
export { RUN_EVENTS_PAGE, runGet, runList, runStop } from './ops/run-reads.js';
export { runFinish, runStart } from './ops/runs.js';
export { boardScan, SCAN_MAX } from './ops/scan.js';
export {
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
} from './ops/sprints.js';
export { syncApply } from './ops/sync.js';
export type { TemplateOut } from './ops/templates.js';
export { templateList } from './ops/templates.js';
export {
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
} from './ops/tickets.js';
export {
  TIME_OPERATIONS,
  timeReport,
  timerDiscard,
  timerFinalize,
  timerResume,
  timerStart,
  timerStatus,
  timerStop,
  timeSettings,
  worklogAdd,
  worklogDelete,
  worklogEdit,
  worklogList,
} from './ops/time.js';
export {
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
} from './ops/workflow.js';
// The query language (docs/QUERY.md).
export * from './query/index.js';
export type {
  GitHubCache,
  GitHubStorage,
  GitHubStorageOptions,
} from './storage/github.js';
export {
  GITHUB_API,
  gitHubCache,
  gitHubStorage,
  isBranchName,
  isRepoName,
} from './storage/github.js';
// Storage: where a board's files live.
export type { MemoryStorage } from './storage/memory.js';
export { memoryLocalStore, memoryStorage } from './storage/memory.js';
export { isSafePath } from './storage/paths.js';
export type {
  Change,
  CommitResult,
  LocalStore,
  Storage,
  StorageChangeEvent,
  StorageEntry,
  StorageFile,
} from './storage/types.js';
// Project templates for `clara init --template`.
export type {
  ProjectTemplate,
  ProjectTemplateName,
  StarterTicket,
} from './templates/project.js';
export { PROJECT_TEMPLATE_NAMES, PROJECT_TEMPLATES } from './templates/project.js';
export * from './time/model.js';
export { FORMAT_VERSION, PACKAGE_NAME, VERSION } from './version.js';
