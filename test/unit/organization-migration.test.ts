import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fixedEnv } from '../../library/env.js';
import {
  timerFinalize,
  timerStart,
  timerStop,
  worklogAdd,
  worklogDelete,
  worklogEdit,
} from '../../library/ops/time.js';
import { MANIFEST, type OrgManifest } from '../../library/organization/types.js';
import { memoryStorage } from '../../library/storage/memory.js';
import { projectRoot, readCatalog } from '../../library/storage/workspace.js';
import { migrateOrganization } from '../../scripts/org-migration.js';
import { PERSON, testBoard } from '../helpers/board.js';
import { tempDir } from '../helpers/tmp.js';

const date = '2026-12-21T15:00:00Z';
const png = Buffer.from('89504e470d0a1a0a000000', 'hex');
function write(root: string, path: string, data: string | Buffer) {
  const p = join(root, path);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}
async function fixture() {
  const path = tempDir('clara-org-migration-');
  const input = join(path, 'input'),
    output = join(path, 'output');
  mkdirSync(input);
  const opts = {
    input,
    output,
    ownerGithubId: '12345',
    ownerLogin: PERSON,
    name: 'Fictional organization',
    timezone: 'America/New_York',
    mode: 'copy' as const,
  };
  const projects = [
    {
      id: randomUUID(),
      slug: 'learning',
      key: 'LRN',
      name: 'Learning',
      archived: false,
      createdAt: date,
      revision: 2,
    },
    {
      id: randomUUID(),
      slug: 'old-ideas',
      key: 'OLD',
      name: 'Old ideas',
      archived: true,
      createdAt: date,
      revision: 1,
    },
  ];
  write(input, 'README.md', 'Fictional test repository and backup\n');
  const catalog = {
    version: 1,
    projects,
    requests: [{ id: 'request-create-1', fingerprint: '{}', project: 'learning' }],
  };
  write(input, 'workspace.json', `${JSON.stringify(catalog)}\n`);
  const boards = [];
  for (const p of projects) {
    const b = testBoard(
      { key: p.key, name: p.name, people: [PERSON, 'legacy-colleague'] },
      { env: fixedEnv({ start: date, stepMs: 0 }) },
    );
    const ticket = await b.create('Original task', {
      estimate_minutes: 240,
      assignee: PERSON,
      description: `![proof](attachments/${p.key}-1/proof.png)`,
    });
    // Native v1.2 events: original add, edit, logical delete and separate remaining log.
    const a = (
      await b.run(worklogAdd, PERSON, {
        ticket,
        date: '2026-11-01',
        minutes: 45,
        request_id: 'time-first-001',
      })
    ).value.logs[0];
    if (!a) throw Error('Missing fixture log');
    await b.run(worklogEdit, PERSON, {
      id: a.id,
      revision: a.revision,
      date: a.date,
      minutes: 60,
      note: 'Revised',
      request_id: 'time-edit-001',
    });
    const d = (
      await b.run(worklogAdd, 'legacy-colleague', {
        ticket,
        date: '2026-10-31',
        minutes: 30,
        request_id: 'time-other-001',
      })
    ).value.logs.find((l) => l.actor === 'legacy-colleague');
    if (!d) throw Error('Missing fixture entry');
    await b.run(worklogDelete, 'legacy-colleague', {
      id: d.id,
      revision: d.revision,
      request_id: 'time-delete-001',
    });
    const snapshot = b.storage.snapshot();
    for (const [f, c] of Object.entries(snapshot)) write(input, `${projectRoot(p.slug)}/${f}`, c);
    write(input, `${projectRoot(p.slug)}/attachments/${p.key}-1/proof.png`, png);
    boards.push({ b, p, ticket });
  }
  return { path, input, output, opts, catalog, boards };
}
describe('offline v1.2 → organization v1.3 migration', () => {
  it('dry-run is read-only, reports original IDs/totals, preserves bytes on copy and validation; rollback old snapshot loads unchanged', async () => {
    const f = await fixture();
    const dry = await migrateOrganization({ ...f.opts, mode: 'dry-run' });
    expect(dry.totalMinutes).toBe(120);
    expect(dry.totalsByProjectLocalDate).toEqual({ '2026-11-01': 120 });
    expect(dry.projects.map((p) => p.worklogIds)).toEqual([
      ['sherwin:time-first-001'],
      ['sherwin:time-first-001'],
    ]);
    expect(dry.legacyActorsNeedingReview).toContain(PERSON); // equal login is NOT trusted historical mapping.
    expect(existsSync(f.output)).toBe(false);
    expect(existsSync(join(f.input, MANIFEST))).toBe(false);
    const copy = await migrateOrganization(f.opts);
    expect(copy.originalFilesVerified).toBe(true);
    expect(copy.byteManifest).toEqual(dry.byteManifest);
    expect(copy.sourceDigest).toBe(dry.sourceDigest);
    expect(
      readFileSync(join(f.output, projectRoot('learning'), 'attachments/LRN-1/proof.png')),
    ).toEqual(png);
    const manifest = JSON.parse(readFileSync(join(f.output, MANIFEST), 'utf8')) as OrgManifest;
    expect(manifest.users).toHaveLength(1);
    expect(manifest.users[0]?.role).toBe('OWNER');
    expect(manifest.users[0]?.legacyActor).toBeUndefined();
    expect(Object.keys(manifest.projectWorkspaces).sort()).toEqual(
      f.catalog.projects.map((p) => p.id).sort(),
    );
    expect(manifest.grants).toEqual([]);
    expect((await migrateOrganization({ ...f.opts, mode: 'validate' })).sourceDigest).toBe(
      dry.sourceDigest,
    );

    // Rehearse restore by copying the untouched previous snapshot to a third isolated folder.
    const rollback = join(f.path, 'rollback');
    cpSync(f.input, rollback, { recursive: true });
    const old = await readCatalog(
      memoryStorage({ 'workspace.json': readFileSync(join(rollback, 'workspace.json'), 'utf8') }),
    );
    expect(old).toEqual(f.catalog);
    const recovered = await migrateOrganization({
      ...f.opts,
      input: rollback,
      output: undefined,
      mode: 'dry-run',
    });
    expect(recovered.byteManifest).toEqual(dry.byteManifest);
    expect(recovered.totalMinutes).toBe(dry.totalMinutes);
    expect(existsSync(join(rollback, MANIFEST))).toBe(false);
    await expect(migrateOrganization(f.opts)).rejects.toThrow('Output already exists');
    await expect(
      migrateOrganization({ ...f.opts, input: f.output, output: undefined, mode: 'dry-run' }),
    ).rejects.toThrow('No second migration');
  });
  it('only explicitly reviewed human actor mapped; no agent, unseen user, or silent inferred identity', async () => {
    const f = await fixture();
    await expect(
      migrateOrganization({ ...f.opts, ownerLegacyActor: 'nonexistent' }),
    ).rejects.toThrow('not present');
    await expect(
      migrateOrganization({ ...f.opts, ownerLegacyActor: 'agent:fake' }),
    ).rejects.toThrow('historical human');
    const result = await migrateOrganization({ ...f.opts, ownerLegacyActor: PERSON });
    expect(result.explicitLegacyOwnerMapping).toBe(PERSON);
    expect(result.legacyActorsNeedingReview).not.toContain(PERSON);
    expect(result.legacyActorsNeedingReview).toContain('legacy-colleague');
    const validation = await migrateOrganization({
      ...f.opts,
      mode: 'validate',
      ownerLegacyActor: PERSON,
    });
    expect(validation.totalMinutes).toBe(result.totalMinutes);
    const auditRoot = join(f.output, 'organization/audit');
    const month = readdirSync(auditRoot)[0];
    if (!month) throw Error('audit month missing');
    const auditFile = readdirSync(join(auditRoot, month))[0];
    if (!auditFile) throw Error('audit event missing');
    expect(readFileSync(join(auditRoot, month, auditFile), 'utf8')).toContain(
      `Explicit owner legacy mapping: ${PERSON}`,
    );
  });
  it('corrupt/duplicate-key catalog and invalid owner prevent writes', async () => {
    const f = await fixture();
    await expect(migrateOrganization({ ...f.opts, ownerGithubId: '000abc' })).rejects.toThrow(
      'numeric',
    );
    write(f.input, 'workspace.json', 'bad');
    await expect(migrateOrganization(f.opts)).rejects.toThrow();
    const bad = structuredClone(f.catalog);
    if (!bad.projects[0] || !bad.projects[1]) throw Error('fixture');
    bad.projects[1].key = bad.projects[0].key;
    write(f.input, 'workspace.json', JSON.stringify(bad));
    await expect(migrateOrganization(f.opts)).rejects.toThrow();
    expect(existsSync(f.output)).toBe(false);
  });
  it('refuses missing attachment, malformed log, stale config, and altered validation target', async () => {
    const f = await fixture();
    rmSync(join(f.input, projectRoot('learning'), 'attachments/LRN-1/proof.png'));
    await expect(migrateOrganization(f.opts)).rejects.toThrow('Referenced attachment missing');
    write(f.input, `${projectRoot('learning')}/attachments/LRN-1/proof.png`, png);
    const log = `${projectRoot('learning')}/activity/2026-12.jsonl`;
    const healthy = readFileSync(join(f.input, log));
    write(f.input, log, 'broken');
    await expect(migrateOrganization(f.opts)).rejects.toThrow('Malformed activity log');
    write(f.input, log, healthy);
    await migrateOrganization(f.opts);
    write(f.output, 'README.md', 'tampered backup');
    await expect(migrateOrganization({ ...f.opts, mode: 'validate' })).rejects.toThrow(
      'Migrated data files differ',
    );
    expect(readFileSync(join(f.input, 'README.md'), 'utf8')).toContain('Fictional test');
  });
  it('rejects parent/self output, symlink, and preexisting stale staging directory without deleting it', async () => {
    const f = await fixture();
    await expect(
      migrateOrganization({ ...f.opts, output: join(f.input, 'child') }),
    ).rejects.toThrow('separate directories');
    const stale = join(f.path, 'stale');
    mkdirSync(stale);
    write(stale, 'sentinel', 'do not delete');
    await expect(migrateOrganization({ ...f.opts, output: stale })).rejects.toThrow(
      'Output already exists',
    );
    expect(readFileSync(join(stale, 'sentinel'), 'utf8')).toBe('do not delete');
    symlinkSync(join(f.input, 'README.md'), join(f.input, 'link'));
    await expect(migrateOrganization(f.opts)).rejects.toThrow('Symlink');
    expect(existsSync(f.output)).toBe(false);
  });
  it('refuses unfinished timer and reserved historical stable actor namespace', async () => {
    const f = await fixture();
    const board = f.boards[0];
    if (!board) throw Error('fixture');
    const { b, p, ticket } = board;
    await b.run(timerStart, PERSON, { ticket, request_id: 'timer-begins-001' });
    for (const [file, data] of Object.entries(b.storage.snapshot()))
      write(f.input, `${projectRoot(p.slug)}/${file}`, data);
    await expect(migrateOrganization(f.opts)).rejects.toThrow('active/pending timers');
    const fresh = await fixture();
    const original = fresh.boards[0];
    if (!original) throw Error('fixture');
    await original.b.run(worklogAdd, 'gh.9876', {
      ticket: original.ticket,
      date: '2026-10-31',
      minutes: 30,
      request_id: 'reserved-actor-01',
    });
    for (const [file, data] of Object.entries(original.b.storage.snapshot()))
      write(fresh.input, `${projectRoot(original.p.slug)}/${file}`, data);
    await expect(migrateOrganization(fresh.opts)).rejects.toThrow('reserved identity namespace');
  });
});

describe('migration CLI and historic v1.2 totals', () => {
  it('actual Node CLI dry-run/copy/validate output remains consistent; exact 22-day v1.2 proof totals survive', async () => {
    const path = tempDir('clara-v12-proof-');
    const input = join(path, 'input'),
      output = join(path, 'output');
    mkdirSync(input);
    const p = {
      id: randomUUID(),
      slug: 'ai-engineer-preparation',
      key: 'AIENG',
      name: 'AI Engineer Preparation',
      archived: false,
      createdAt: date,
      revision: 1,
    };
    write(input, 'workspace.json', JSON.stringify({ version: 1, projects: [p], requests: [] }));
    const board = testBoard(
      { key: p.key, name: p.name },
      { env: fixedEnv({ start: date, stepMs: 0 }) },
    );
    const weekdays = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 9, i + 1)))
      .filter((d) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
      .map((d) => d.toISOString().slice(0, 10));
    let seed = 1427; // exactly the arithmetic fixture in scripts/workspace-browser-proof.ts
    for (const [i, d] of weekdays.entries()) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const generated = 120 + Math.floor((seed / 4294967296) * 25) * 15;
      const ticket = await board.create(`Synthetic study task ${i + 1}`, { estimate_minutes: 360 });
      await board.run(worklogAdd, PERSON, {
        ticket,
        date: d,
        minutes: i === 0 ? 405 : generated,
        request_id: `oct-fixture-${i}`,
      });
    }
    for (const [f, c] of Object.entries(board.storage.snapshot()))
      write(input, `${projectRoot(p.slug)}/${f}`, c);
    const run = (...args: string[]) => {
      const script = fileURLToPath(new URL('../../scripts/org-migration.mjs', import.meta.url));
      const result = spawnSync(
        process.execPath,
        [script, '--input', input, '--owner-github-id', '12345', '--owner-login', PERSON, ...args],
        { encoding: 'utf8' },
      );
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as Awaited<ReturnType<typeof migrateOrganization>>;
    };
    const dry = run('--dry-run', '--output', output);
    expect(dry.totalMinutes).toBe(6975);
    expect(dry.projects[0]?.activeWorklogs).toBe(22);
    expect(dry.projects[0]?.tickets).toBe(22);
    expect(existsSync(output)).toBe(false);
    const copy = run('--output', output),
      validation = run('--output', output, '--validate');
    expect(copy.totalMinutes).toBe(6975);
    expect(validation.totalsByProjectLocalDate).toEqual(copy.totalsByProjectLocalDate);
    expect(copy.sourceDigest).toBe(dry.sourceDigest);
    expect(validation.byteManifest).toEqual(copy.byteManifest);
  });
  it('confirmed long timer across the DST fall-back retains physical minutes and local dates', async () => {
    const path = tempDir('clara-dst-migration-'),
      input = join(path, 'input'),
      output = join(path, 'output');
    mkdirSync(input);
    const p = {
      id: randomUUID(),
      slug: 'dst-project',
      key: 'DST',
      name: 'DST fixture',
      archived: false,
      createdAt: date,
      revision: 1,
    };
    write(input, 'workspace.json', JSON.stringify({ version: 1, projects: [p], requests: [] }));
    const env = fixedEnv({ start: '2026-11-01T03:30:00Z', stepMs: 0 });
    const b = testBoard({ key: p.key, name: p.name }, { env });
    const t = await b.create('Overnight timer');
    const started = (await b.run(timerStart, PERSON, { ticket: t, request_id: 'dst-start-001' }))
      .value.timer;
    if (!started) throw Error('timer');
    env.advance(25 * 60 * 60 * 1000);
    await b.run(timerStop, PERSON, { id: started.id, request_id: 'dst-stopped-001' });
    await b.run(timerFinalize, PERSON, {
      id: started.id,
      request_id: 'dst-final-001',
      confirm_long: true,
    });
    for (const [f, c] of Object.entries(b.storage.snapshot()))
      write(input, `${projectRoot(p.slug)}/${f}`, c);
    const migrated = await migrateOrganization({
      input,
      output,
      mode: 'copy',
      ownerGithubId: '12345',
      ownerLogin: PERSON,
      name: 'Fixture',
      timezone: 'America/New_York',
    });
    expect(migrated.totalMinutes).toBe(1500);
    expect(migrated.totalsByProjectLocalDate).toEqual({ '2026-10-31': 30, '2026-11-01': 1470 });
  });
});
