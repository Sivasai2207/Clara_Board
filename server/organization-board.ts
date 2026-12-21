import { fail } from '../library/errors.js';
import { parseConfig } from '../library/format/config.js';
import { parseTicket } from '../library/format/ticket.js';
import { publicOrganizationActivity } from '../library/log/effective.js';
import type { Session } from '../library/ops/engine.js';
import { canProject, manageProject, roster } from '../library/organization/authz.js';
import { primaryTeamForDate, userForActor } from '../library/organization/effort.js';
import { auditChange, type OrgStore } from '../library/organization/store.js';
import { actorId, isAdmin, type OrgSnapshot, type OrgUser } from '../library/organization/types.js';
import { assertSafePath, assertSafePrefix } from '../library/storage/paths.js';
import type { Storage } from '../library/storage/types.js';
import { projectRoot } from '../library/storage/workspace.js';

const notFound = () => fail('NOT_FOUND', 'Project not found.', 'Choose an accessible project.');
const denied = () =>
  fail(
    'NO_ACCESS',
    'This action is not available to your account.',
    'Ask a project administrator.',
  );
const stale = () => fail('CONFLICT', 'Project or access changed.', 'Refresh and retry.');
export function archived(s: OrgSnapshot, pid: string): boolean {
  return (
    !!s.catalog.projects.find((p) => p.id === pid)?.archived ||
    !!s.manifest.workspaces.find((w) => w.id === s.manifest.projectWorkspaces[pid])?.archived
  );
}
export interface OrgBoardContext {
  s: OrgSnapshot;
  u: OrgUser;
  pid: string;
  agent?: { credentialId: string };
}
export const contexts = new WeakMap<Session, OrgBoardContext>();
export function orgBoardSession(
  store: OrgStore,
  s: OrgSnapshot,
  u: OrgUser,
  pid: string,
  agent?: { credentialId: string },
): Session {
  const project = s.catalog.projects.find((x) => x.id === pid);
  if (!project || !canProject(s, u, pid)) throw notFound();
  if (agent && archived(s, pid)) throw denied();
  const prefix = projectRoot(project.slug);
  const root = store.root,
    read = store.readAt(s.revision);
  // Each access is pinned to the revision at which ACL and catalog were checked.
  // Any intervening commit aborts, even reads; a caller must reauthorize from a fresh snapshot.
  const guard = async () => {
    if ((await root.version()) !== s.revision) throw stale();
  };
  const safe = (path: string) => prefix + '/' + assertSafePath(path);
  const guarded = async <T>(f: () => Promise<T>): Promise<T> => {
    if (read !== root) return f();
    await guard();
    const result = await f();
    await guard();
    return result;
  };
  const storage: Storage = {
    kind: root.kind,
    version: async () => {
      await guard();
      return s.revision;
    },
    read: (path) =>
      guarded(async () => {
        const file = await read.read(safe(path));
        if (path === 'config.json') {
          if (!file) throw stale();
          const cfg = parseConfig(file.content);
          if (cfg.key !== project.key || cfg.name !== project.name) throw stale();
        }
        return file;
      }),
    readBytes: (path) => guarded(() => read.readBytes(safe(path))),
    list: (path) =>
      guarded(async () => {
        const part = assertSafePrefix(path);
        return (await read.list(prefix + (part ? '/' + part : ''))).map((x) => ({
          ...x,
          path: x.path.slice(prefix.length + 1),
        }));
      }),
    async commit(changes, message, expected) {
      await guard();
      if (archived(s, pid) || expected !== s.revision) throw denied();
      if (agent) {
        const c = s.manifest.credentials.find((c) => c.id === agent.credentialId);
        if (
          !c ||
          c.userId !== u.id ||
          c.projectId !== pid ||
          c.revokedAt ||
          c.expiresAt <= store.env.clock.now().toISOString()
        )
          throw denied();
      }
      for (const change of changes) {
        assertSafePath(change.path);
        if (change.path === 'config.json') {
          if (agent || !isAdmin(u) || change.type !== 'write' || typeof change.content !== 'string')
            throw denied();
          const parsed = parseConfig(change.content);
          if (parsed.name !== project.name || parsed.key !== project.key) throw denied();
        }
        if (
          /^(tickets|archive)\/[^/]+\.md$/.test(change.path) &&
          change.type === 'write' &&
          typeof change.content === 'string'
        ) {
          const parsed = parseTicket(change.content);
          const previous =
            (await read.read(safe(change.path))) ??
            (await read.read(
              safe(
                change.path.startsWith('archive/')
                  ? change.path.replace('archive/', 'tickets/')
                  : change.path.replace('tickets/', 'archive/'),
              ),
            ));
          const old = previous ? parseTicket(previous.content).assignee : undefined;
          if (
            parsed.assignee !== old &&
            parsed.assignee &&
            !roster(s, pid).some((person) => actorId(person) === parsed.assignee) &&
            !(
              parsed.assignee.startsWith('agent:') &&
              (await read.read(safe('agents/' + parsed.assignee.slice(6) + '.md')))
            )
          )
            throw denied();
        }
      }
      await guard();
      return root.commit(
        [
          ...changes.map((c) => ({ ...c, path: safe(c.path) })),
          auditChange(
            store.env,
            u.id,
            agent ? 'mcp.board.write' : 'board.write',
            pid,
            agent?.credentialId,
          ),
        ],
        message,
        s.revision,
      );
    },
  };
  const session: Session = {
    storage,
    env: store.env,
    organizationPeople: roster(s, pid).map(actorId),
    correctReportingTime: !agent && isAdmin(u),
    ownsReportingActor: (actor) => !agent && userForActor(s.manifest, actor)?.id === u.id,
    resolveReportingTeam: (actor, date) => primaryTeamForDate(s.manifest, actor, date),
  };
  contexts.set(session, { s, u, pid, ...(agent ? { agent } : {}) });
  return session;
}
// Explicit allowlist; new operations are denied until reviewed. No local command,
// webhook execution, import, migration, agent orchestration, or arbitrary brain writes.
const reads = new Set([
  'board.get',
  'board.at',
  'project.show',
  'project.standup',
  'config.get',
  'ticket.get',
  'ticket.list',
  'ticket.next',
  'ticket.context',
  'ticket.review',
  'ticket.changes',
  'idea.get',
  'sprint.list',
  'sprint.show',
  'sprint.burndown',
  'release.list',
  'view.list',
  'template.list',
  'activity.list',
  'activity.inbox',
  'time.report',
  'worklog.list',
  'timer.status',
  'insights.flow',
  'insights.work',
  'insights.forecast',
  'insights.scorecard',
  'pr.list',
  'run.list',
  'run.get',
  'session.list',
  'knowledge.list',
  'knowledge.get',
  'knowledge.pages',
  'knowledge.page',
  'brain.map',
  'brain.read',
  'brain.search',
  'brain.lint',
  'plan.list',
  'plan.show',
  'routine.list',
  'doctor.check',
]);
const writes = new Set([
  'ticket.create',
  'ticket.update',
  'ticket.assign',
  'ticket.move',
  'ticket.comment',
  'ticket.link',
  'ticket.unlink',
  'ticket.rank',
  'ticket.block',
  'ticket.answer',
  'attachment.add',
  'idea.update',
  'sprint.create',
  'sprint.update',
  'sprint.start',
  'sprint.close',
  'worklog.add',
  'worklog.edit',
  'worklog.delete',
  'timer.start',
  'timer.stop',
  'timer.resume',
  'timer.discard',
  'timer.finalize',
  'view.save',
  'view.delete',
]);
const adminWrites = new Set([
  'ticket.archive',
  'ticket.restore',
  'ticket.approve',
  'ticket.request_changes',
  'ticket.reject',
  'release.create',
  'release.ship',
  'time.settings',
  'config.set',
]);
const rawSensitiveReads = new Set([
  'ticket.context',
  'doctor.check',
  'board.at',
  'activity.inbox',
  'project.standup',
  'insights.work',
  'insights.scorecard',
  'brain.map',
  'brain.read',
  'brain.search',
  'brain.lint',
  'knowledge.get',
  'knowledge.list',
  'knowledge.pages',
  'knowledge.page',
  'plan.show',
  'plan.list',
  'session.list',
  'run.get',
  'run.list',
  'routine.list',
]);
export function authorizeBoard(ctx: OrgBoardContext, name: string, input: unknown): void {
  const { s, u, pid } = ctx;
  if (!reads.has(name) && !writes.has(name) && !adminWrites.has(name)) throw denied();
  if (!manageProject(s, u, pid) && rawSensitiveReads.has(name)) throw denied();
  if (!reads.has(name) && archived(s, pid)) throw denied();
  if (adminWrites.has(name) && !isAdmin(u)) throw denied();
  if (name === 'config.set') {
    const key = (input as { key?: unknown })?.key;
    // Only board-local, non-executable settings. All authorization is in the org manifest.
    if (typeof key !== 'string' || !/^(wip_limits\.[a-z_]+|stale_after_minutes)$/.test(key))
      throw denied();
  }
  if (name === 'ticket.assign' || name === 'ticket.create') {
    const assignee = (input as { assignee?: unknown })?.assignee;
    if (
      assignee !== undefined &&
      assignee !== null &&
      (typeof assignee !== 'string' ||
        (!roster(s, pid).some((p) => actorId(p) === assignee) && !assignee.startsWith('agent:')))
    )
      throw denied();
  }
}
export function filteredBoardValue(ctx: OrgBoardContext, name: string, raw: unknown): unknown {
  const { s, u, pid } = ctx;
  const manager = manageProject(s, u, pid);
  const v = raw as Record<string, unknown> | null;
  if (!v || typeof v !== 'object') return raw;
  const own = (actor: unknown) =>
    actor === actorId(u) || (!!u.legacyActor && actor === u.legacyActor);
  if (Array.isArray(v.logs))
    return {
      ...v,
      logs: manager
        ? v.logs.map((l) => (own(l.actor) ? l : { ...l, note: '' }))
        : v.logs.filter((l) => own(l.actor)),
    };
  if (name === 'activity.list' && Array.isArray(v.events))
    return { ...v, events: v.events.filter(publicOrganizationActivity) };
  if (v.config && typeof v.config === 'object') {
    const config = {
      ...(v.config as Record<string, unknown>),
      people: roster(s, pid).map(actorId),
      notify: [],
      extra: {},
      checks: [],
      routines: [],
      routing: [],
      router: { command: null },
      brain: undefined,
      conductor: { ...(v.config as { conductor?: object }).conductor, setup: [] },
    };
    return { ...v, config };
  }
  if (name === 'project.show') return { ...v, people: roster(s, pid).map(actorId) };
  return raw;
}
export const operationInventory = {
  reads: [...reads],
  writes: [...writes],
  adminWrites: [...adminWrites],
  scopedManagerReads: [...rawSensitiveReads],
};
