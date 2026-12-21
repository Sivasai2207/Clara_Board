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
