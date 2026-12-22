import { describe, expect, it } from 'vitest';
import { systemEnv } from '../../../library/env.js';
import { execute } from '../../../library/ops/engine.js';
import { projectInit } from '../../../library/ops/project.js';
import { ticketCreate } from '../../../library/ops/tickets.js';
import { canProject, canWorkspace, manageProject } from '../../../library/organization/authz.js';
import { OrgStore, validateManifest } from '../../../library/organization/store.js';
import {
  actorId,
  type OrgManifest,
  type OrgSnapshot,
} from '../../../library/organization/types.js';
import { memoryStorage } from '../../../library/storage/memory.js';
import { orgBoardSession } from '../../../server/organization-board.js';
import { readLoginHistory } from '../../../server/organization-login-history.js';
import {
  readWaiting,
  waitingIdentity,
  waitingView,
} from '../../../server/organization-onboarding.js';
import { acceptIdentity, sessionUser } from '../../../server/organization-session.js';

async function fixture() {
  const env = systemEnv(),
    root = memoryStorage();
  const now = new Date().toISOString(),
    id = () => crypto.randomUUID();
  const owner = {
    id: id(),
    githubId: '1',
    login: 'owner',
    name: 'Owner',
    role: 'OWNER' as const,
    status: 'ACTIVE' as const,
    authVersion: 0,
    createdAt: now,
  };
  const employee = {
    id: id(),
    githubId: '2',
    login: 'alice',
    name: 'Alice',
    role: 'USER' as const,
    status: 'ACTIVE' as const,
    authVersion: 0,
    createdAt: now,
  };
  const invited = {
    id: id(),
    githubId: '3',
    login: 'dana',
    name: 'Dana',
    role: 'USER' as const,
    status: 'INVITED' as const,
    authVersion: 0,
    createdAt: now,
    inviteExpires: new Date(Date.now() + 600000).toISOString(),
  };
  const wid = id(),
    pid = id(),
    pid2 = id();
  const manifest: OrgManifest = {
    version: 3,
    id: id(),
    name: 'Test org',
    timezone: 'UTC',
    ownerId: owner.id,
    users: [owner, employee, invited],
    workspaces: [
      {
        id: wid,
        slug: 'workspace',
        name: 'Workspace',
        description: '',
        archived: false,
        createdAt: now,
        createdBy: owner.id,
      },
    ],
    projectWorkspaces: { [pid]: wid, [pid2]: wid },
    grants: [
      {
        scope: 'project',
        scopeId: pid,
        userId: employee.id,
        role: 'MEMBER',
        createdAt: now,
        grantedBy: owner.id,
      },
    ],
    teams: [],
    memberships: [],
    credentials: [],
    receipts: {},
    createdAt: now,
  };
  const catalog: OrgSnapshot['catalog'] = {
    version: 1,
    requests: [],
    projects: [
      {
        id: pid,
        slug: 'project-a',
        key: 'AA',
        name: 'Project A',
        createdAt: now,
        revision: 1,
        archived: false,
      },
      {
        id: pid2,
        slug: 'project-b',
        key: 'BB',
        name: 'Project B',
        createdAt: now,
        revision: 1,
        archived: false,
      },
    ],
  };
  const board = memoryStorage();
  await execute(projectInit, { storage: board, env }, actorId(owner), {
    name: 'Project A',
    key: 'AA',
    people: [actorId(owner)],
  });
  await root.commit(
    [
      { type: 'write', path: 'organization/manifest.json', content: JSON.stringify(manifest) },
      { type: 'write', path: 'workspace.json', content: JSON.stringify(catalog) },
      ...Object.entries(board.snapshot()).map(([path, content]) => ({
        type: 'write' as const,
        path: 'projects/project-a/.clara/' + path,
        content,
      })),
    ],
    'fixture',
  );
  return {
    root,
    env,
    owner,
    employee,
    invited,
    wid,
    pid,
    pid2,
    store: new OrgStore(root, env, '1'),
  };
}
describe('organization core threat cases', () => {
  it('denies sibling project and manager escalation from regular grant', async () => {
    const f = await fixture(),
      s = await f.store.snapshot();
    expect(canWorkspace(s, f.employee, f.wid)).toBe(true);
    expect(canProject(s, f.employee, f.pid)).toBe(true);
    expect(canProject(s, f.employee, f.pid2)).toBe(false);
    expect(manageProject(s, f.employee, f.pid)).toBe(false);
    expect(() => orgBoardSession(f.store, s, f.employee, f.pid2)).toThrow();
  });
  it('fresh CAS prevents a board write that was planned before grant revocation', async () => {
    const f = await fixture(),
      s = await f.store.snapshot();
    const stale = orgBoardSession(f.store, s, f.employee, f.pid);
    await f.store.transact(f.owner.id, 'revoke', f.pid, undefined, {}, (shot) => {
      shot.manifest.grants = [];
      return { result: null };
    });
    await expect(
      execute(ticketCreate, stale, actorId(f.employee), { title: 'Stale denied' }),
    ).rejects.toThrow();
    expect((await f.root.list('projects/project-a/.clara/tickets')).length).toBe(0);
    expect(() =>
      orgBoardSession(
        f.store,
        { ...s, manifest: { ...s.manifest, grants: [] } },
        f.employee,
        f.pid,
      ),
    ).toThrow();
  });
  it('keeps a capped private sign-in history and migrates the previous timestamp on first sign-in', async () => {
    const f = await fixture();
    const legacyAt = '2026-01-01T00:00:00.000Z';
    await f.store.transact(f.owner.id, 'fixture', f.owner.id, undefined, {}, (_s, u) => {
      u.lastLoginAt = legacyAt;
      return { result: true };
    });
    const owner = (await f.store.snapshot()).manifest.users.find((u) => u.id === f.owner.id);
    if (!owner) throw Error('Missing fixture owner');
    expect(await readLoginHistory(f.store, owner)).toEqual([
      { at: legacyAt, action: 'session.login' },
    ]);
    const login = { id: '1', login: 'owner', name: 'Owner' };
    let current = await acceptIdentity(f.store, login);
    expect((await readLoginHistory(f.store, current)).at(-1)?.at).toBe(legacyAt);
    for (let i = 0; i < 23; i++) current = await acceptIdentity(f.store, login);
    const history = await readLoginHistory(f.store, current);
    expect(history).toHaveLength(20);
    expect(history[0]?.at).toBe(current.lastLoginAt);
    expect(history.map((e) => e.at)).toEqual(
      history
        .map((e) => e.at)
        .sort()
        .reverse(),
    );
    expect(await readLoginHistory(f.store, f.employee)).toEqual([]);
  });
  it('matches waiting proofs by ID, refuses expired and suspended invites and expires on the hour', async () => {
    const f = await fixture();
    const s = await f.store.snapshot();
    const invite = s.manifest.users.find((u) => u.id === f.invited.id);
    if (!invite) throw Error('Missing fixture invite');
    const identity = { id: invite.githubId, login: 'renamed-dana', name: 'Dana' };
    const now = Date.now();
    const pending = waitingIdentity(identity, now);
    expect(readWaiting(pending, now + 3599999)).toEqual(pending);
    expect(readWaiting(pending, now + 3600000)).toBeUndefined();
    expect(waitingView(s, identity, new Date(now)).canCompleteOnboarding).toBe(true);
    expect(waitingView(s, { ...identity, id: '4' }, new Date(now)).canCompleteOnboarding).toBe(
      false,
    );
    expect(
      waitingView(s, identity, new Date(invite.inviteExpires ?? '')).canCompleteOnboarding,
    ).toBe(false);
    invite.status = 'SUSPENDED';
    expect(waitingView(s, identity, new Date(now)).canCompleteOnboarding).toBe(false);
    await expect(
      acceptIdentity(f.store, { id: '1', login: 'owner', name: 'Owner' }, 'invitation'),
    ).rejects.toMatchObject({ code: 'NO_ACCESS' });
  });
  it('registers a verified GitHub identity only via OAuth and deduplicates concurrent sign-ins', async () => {
    const f = await fixture();
    const identity = { id: '99', login: 'unassigned', name: 'New Clara user' };
    await expect(acceptIdentity(f.store, identity, 'invitation')).rejects.toMatchObject({
      code: 'NO_ACCESS',
    });
    const [a, b] = await Promise.all([
      acceptIdentity(f.store, identity, 'oauth'),
      acceptIdentity(f.store, identity, 'oauth'),
    ]);
    expect(a.id).toBe(b.id);
    expect(b).toMatchObject({ role: 'USER', status: 'ACTIVE', githubId: identity.id });
    expect(b.lastLoginAt).toBeTruthy();
    const s = await f.store.snapshot();
    expect(s.manifest.users.filter((u) => u.githubId === identity.id)).toHaveLength(1);
    expect(s.manifest.grants.some((g) => g.userId === b.id)).toBe(false);
    expect(canWorkspace(s, b, f.wid)).toBe(false);
    expect(canProject(s, b, f.pid)).toBe(false);
    expect(await readLoginHistory(f.store, b)).toHaveLength(2);
  });
  it('refuses expired and suspended identities even in OAuth registration mode', async () => {
    const f = await fixture();
    const identity = { id: f.invited.githubId, login: f.invited.login, name: f.invited.name };
    await f.store.transact(f.owner.id, 'fixture.expire', f.invited.id, undefined, {}, (s) => {
      const invited = s.manifest.users.find((u) => u.id === f.invited.id);
      if (!invited) throw Error('missing invite');
      invited.inviteExpires = '2000-01-01T00:00:00.000Z';
      return { result: true };
    });
    await expect(acceptIdentity(f.store, identity, 'oauth')).rejects.toMatchObject({
      code: 'NO_ACCESS',
    });
    await f.store.transact(f.owner.id, 'fixture.suspend', f.invited.id, undefined, {}, (s) => {
      const invited = s.manifest.users.find((u) => u.id === f.invited.id);
      if (!invited) throw Error('missing invite');
      invited.status = 'SUSPENDED';
      return { result: true };
    });
    await expect(acceptIdentity(f.store, identity, 'oauth')).rejects.toMatchObject({
      code: 'NO_ACCESS',
    });
    expect(
      (await f.store.snapshot()).manifest.users.filter((u) => u.githubId === identity.id),
    ).toHaveLength(1);
  });
  it('reserves the final account slots for invitations without blocking existing logins', async () => {
    const f = await fixture();
    await f.store.transact(f.owner.id, 'fixture.capacity', f.owner.id, undefined, {}, (s) => {
      while (s.manifest.users.length < 450) {
        const index = s.manifest.users.length;
        s.manifest.users.push({
          id: crypto.randomUUID(),
          githubId: String(1000 + index),
          login: `person-${index}`,
          name: 'Unassigned person',
          role: 'USER',
          status: 'ACTIVE',
          authVersion: 1,
          createdAt: f.owner.createdAt,
        });
      }
      return { result: true };
    });
    await expect(
      acceptIdentity(f.store, { id: '99', login: 'new', name: 'New' }, 'oauth'),
    ).rejects.toMatchObject({
      code: 'NO_ACCESS',
      message: expect.stringContaining('registration is full'),
    });
    expect(
      (await acceptIdentity(f.store, { id: '1', login: 'owner', name: 'Owner' }, 'oauth')).id,
    ).toBe(f.owner.id);
    expect((await f.store.snapshot()).manifest.users).toHaveLength(450);
  });
  it('validates immutable identity, invite acceptance, rename, suspension and auth version', async () => {
    const f = await fixture();
    await expect(
      acceptIdentity(f.store, { id: '4', login: 'dana', name: 'Wrong identity' }),
    ).rejects.toThrow();
    const d = await acceptIdentity(f.store, { id: '3', login: 'new-dana', name: 'Dana' });
    expect(d.id).toBe(f.invited.id);
    expect(d.status).toBe('ACTIVE');
    expect(d.inviteExpires).toBeUndefined();
    const session = { id: d.id, version: d.authVersion };
    expect(sessionUser(await f.store.snapshot(), session).login).toBe('new-dana');
    await f.store.transact(f.owner.id, 'suspend', d.id, undefined, {}, (s) => {
      const u = s.manifest.users.find((x) => x.id === d.id);
      if (!u) throw Error('missing fixture');
      u.status = 'SUSPENDED';
      u.authVersion++;
      return { result: null };
    });
    expect(() =>
      sessionUser(
        {
          ...({} as OrgSnapshot),
          manifest: { ...({} as OrgManifest), users: [{ ...d, status: 'SUSPENDED' }] },
        },
        session,
      ),
    ).toThrow();
    await expect(
      acceptIdentity(f.store, { id: '3', login: 'new-dana', name: 'Dana' }),
    ).rejects.toThrow();
  });
  it('does not replay private result or silently accept changed request', async () => {
    const f = await fixture();
    const change = () =>
      f.store.transact(f.owner.id, 'test', 'some-target', 'same-key-001', { x: 1 }, () => ({
        result: { private: 'not persisted' },
      }));
    expect(await change()).toEqual({ private: 'not persisted' });
    expect(await change()).toEqual({ replayed: true });
    expect(await f.root.read('organization/manifest.json')).not.toHaveProperty(
      'content',
      expect.stringContaining('not persisted'),
    );
    await expect(
      f.store.transact(f.owner.id, 'test', 'some-target', 'same-key-001', { x: 2 }, () => ({
        result: null,
      })),
    ).rejects.toThrow();
  });
  it('fails closed on missing owner, mapping or schema', async () => {
    const f = await fixture(),
      s = await f.store.snapshot();
    expect(() =>
      validateManifest({ ...s.manifest, ownerId: crypto.randomUUID() }, s.catalog),
    ).toThrow();
    expect(() => validateManifest({ ...s.manifest, projectWorkspaces: {} }, s.catalog)).toThrow();
    expect(() => validateManifest({ ...s.manifest, version: 4 }, s.catalog)).toThrow();
    await expect(new OrgStore(f.root, f.env, '999').snapshot()).rejects.toThrow();
  });
});
