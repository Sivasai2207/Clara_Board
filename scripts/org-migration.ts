/** Offline-only v1.2 data export migration. No live API, no source mutations.
 * Byte manifests are computed on both sides and staging is published only after verification.
 * Reports may contain private legacy labels/project names; store them outside the data repository.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseConfig } from '../library/format/config.js';
import { parseLog, sortEvents } from '../library/format/events.js';
import { parseTicket } from '../library/format/ticket.js';
import { attachmentRef, IMAGE_TYPES, sniffImage } from '../library/model/attachments.js';
import { isPersonName } from '../library/model/ids.js';
import type { Event } from '../library/model/types.js';
import { validateManifest } from '../library/organization/store.js';
import {
  type AuditEvent,
  actorId,
  MANIFEST,
  type OrgManifest,
} from '../library/organization/types.js';
import { memoryStorage } from '../library/storage/memory.js';
import { assertSafePath } from '../library/storage/paths.js';
import { type Catalog, projectRoot, readCatalog } from '../library/storage/workspace.js';
import { allocations, foldTime, validDate } from '../library/time/model.js';

interface Options {
  input: string;
  output?: string;
  mode: 'dry-run' | 'copy' | 'validate';
  ownerGithubId: string;
  ownerLogin: string;
  ownerLegacyActor?: string;
  name: string;
  timezone: string;
}
interface Entry {
  path: string;
  bytes: number;
  sha256: string;
}
interface Inventory {
  files: Map<string, Buffer>;
  entries: Entry[];
  digest: string;
  bytes: number;
}
const MAX_FILES = 100_000;
const MAX_BYTES = 500 * 1024 * 1024;
const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
function reject(message: string): never {
  throw Error(message);
}

function inventory(root: string): Inventory {
  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  let bytes = 0;
  function visit(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const path = relative(root, full).split(sep).join('/');
      const stat = lstatSync(full);
      if (stat.isSymbolicLink())
        reject(`Symlink is not permitted in an exported data tree: ${path}`);
      // .git belongs to the full backup. Exported data trees are intentionally tracked data only.
      if (path === '.git') continue;
      if (path.split('/').some((s) => ['.git', '.local', '.cache'].includes(s.toLowerCase())))
        reject(`Machine-local or nested Git metadata is not an exported board record: ${path}`);
      assertSafePath(path);
      const normalized = path.normalize('NFC').toLowerCase();
      if (seen.has(normalized)) reject(`Case/normalization collision in export: ${path}`);
      seen.add(normalized);
      if (stat.isDirectory()) visit(full);
      else if (stat.isFile()) {
        if (stat.nlink !== 1) reject(`Hard-linked files are not permitted in the export: ${path}`);
        bytes += stat.size;
        if (files.size >= MAX_FILES || bytes > MAX_BYTES)
          reject('Export exceeds the offline migration safety limit (100k files, 500 MiB).');
        const content = readFileSync(full);
        if (content.length !== stat.size) reject('Input changed during inventory.');
        files.set(path, content);
      } else reject(`Unsupported filesystem entry: ${path}`);
    }
  }
  visit(root);
  const entries = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, data]) => ({ path, bytes: data.length, sha256: sha(data) }));
  return { files, entries, digest: sha(JSON.stringify(entries)), bytes };
}
function text(files: Map<string, Buffer>, path: string): string {
  const bytes = files.get(path);
  if (!bytes) reject(`Required record is missing: ${path}`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return reject(`Invalid UTF-8 in: ${path}`);
  }
}
function assertOutside(a: string, b: string) {
  const within = (parent: string, child: string) => {
    const rel = relative(parent, child);
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
  };
  if (within(a, b) || within(b, a)) reject('Input and output must be separate directories.');
}
function directory(path: string): string {
  if (!lstatSync(path).isDirectory()) reject('Expected a real directory (no symlinks).');
  return realpathSync(path);
}
function outputPath(path: string, mode: Options['mode']) {
  const target = resolve(path);
  const parent = directory(dirname(target));
  const out = join(parent, basename(target));
  if (mode === 'validate') return directory(out);
  if (existsSync(out)) reject('Output already exists; never overwrite an existing export.');
  return out;
}
const validZone = (tz: string) => {
  new Intl.DateTimeFormat('en-US', { timeZone: tz });
};
function validateOptions(o: Options) {
  if (!/^[1-9][0-9]{0,19}$/.test(o.ownerGithubId))
    reject('Owner GitHub ID must be verified numeric text.');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(o.ownerLogin))
    reject('Owner login must match a verified GitHub login.');
  if (o.ownerLegacyActor !== undefined && !isPersonName(o.ownerLegacyActor))
    reject('Legacy actor must be a historical human identity; agents/system cannot be mapped.');
  if (!o.name.trim() || o.name !== o.name.trim() || o.name.length > 120 || /[\r\n\t]/.test(o.name))
    reject('Organization name must be 1–120 characters on one line.');
  validZone(o.timezone);
}
async function inspect(source: Inventory) {
  if (
    source.files.has(MANIFEST) ||
    [...source.files.keys()].some((p) => p === 'organization' || p.startsWith('organization/'))
  )
    reject('Input already has organization records. No second migration or overwrite.');
  if ([...source.files.keys()].some((p) => p === '.clara' || p.startsWith('.clara/')))
    reject('Expected a v1.2 hosted workspace export; migrate a legacy single-board export first.');
  const raw = text(source.files, 'workspace.json');
  if (raw.length > 3_000_000) reject('Workspace catalog exceeds supported size.');
  const catalog = await readCatalog(memoryStorage({ 'workspace.json': raw }));
  if (!catalog) return reject('Workspace catalog missing.');
  const knownRoots = catalog.projects.map((p) => `${projectRoot(p.slug)}/`);
  for (const path of source.files.keys())
    if (path.startsWith('projects/') && !knownRoots.some((prefix) => path.startsWith(prefix)))
      reject(`Uncataloged project file: ${path}`);
  const historicalActors = new Set<string>();
  const worklogActors = new Map<string, number>();
  const byDate = new Map<string, number>();
  const results = [];
  let total = 0;
  function recordActor(actor: string) {
    if (!actor || typeof actor !== 'string') reject('Invalid historical actor.');
    historicalActors.add(actor);
  }
  for (const p of catalog.projects) {
    const prefix = `${projectRoot(p.slug)}/`;
    const files = source.files;
    const config = parseConfig(text(files, `${prefix}config.json`));
    if (config.key !== p.key || config.name !== p.name)
      reject(`Project/catalog identity mismatch: ${p.slug}`);
    for (const name of config.people) recordActor(name);
    const events: Event[] = [];
    const duplicates = new Map<string, string>();
    const ticketIds = new Set<string>();
    let attachments = 0;
    for (const [path, bytes] of files) {
      if (!path.startsWith(prefix)) continue;
      const local = path.slice(prefix.length);
      if (/^(tickets|archive)\/[^/]+\.md$/.test(local)) {
        const ticket = parseTicket(text(files, path));
        if (
          !ticket.id.startsWith(`${p.key}-`) ||
          local.split('/')[1] !== `${ticket.id}.md` ||
          ticketIds.has(ticket.id)
        )
          reject(`Ticket ID conflict or foreign key: ${path}`);
        ticketIds.add(ticket.id);
        if (ticket.assignee) recordActor(ticket.assignee);
      } else if (/^activity\/\d{4}-\d{2}\.jsonl$/.test(local)) {
        const parsed = parseLog(text(files, path));
        if (parsed.problems.length)
          reject(`Malformed activity log ${path} (line ${parsed.problems[0]?.line}).`);
        for (const event of parsed.events) {
          const encoded = JSON.stringify(event);
          if (duplicates.has(event.id) && duplicates.get(event.id) !== encoded)
            reject(`Conflicting records for event ID ${event.id} in ${p.slug}`);
          duplicates.set(event.id, encoded);
          events.push(event);
          recordActor(event.actor);
          if (event.kind === 'worklog_added' || event.kind === 'worklog_edited') {
            const log = event.data?.log;
            if (
              !log ||
              typeof log !== 'object' ||
              !('actor' in log) ||
              typeof log.actor !== 'string'
            )
              reject(`Invalid time log event: ${event.id}`);
            recordActor(log.actor);
          }
        }
      } else if (local.startsWith('attachments/')) {
        const ref = attachmentRef(local);
        const type = sniffImage(bytes);
        if (!ref || !type || !ref.name.endsWith(`.${IMAGE_TYPES[type]}`))
          reject(`Unsupported or damaged attachment: ${path}`);
        attachments++;
      }
      // Native inline image references only. Do not resolve remote links or external imports.
      if (/\.(?:md|jsonl)$/.test(local)) {
        for (const match of text(files, path).matchAll(
          /!\[[^\]\r\n]*\]\((attachments\/[A-Z][A-Z0-9]{1,7}-[1-9][0-9]{0,8}\/[a-z0-9][a-z0-9-]*\.(?:png|jpg|gif|webp))\)/g,
        )) {
          const ref = match[1];
          if (ref && attachmentRef(ref) && !files.has(prefix + ref))
            reject(`Referenced attachment missing: ${prefix}${ref}`);
        }
      }
    }
    const folded = foldTime(sortEvents(events));
    validZone(folded.timezone);
    if (folded.timers.length)
      reject(
        'Resolve active/pending timers in project ' +
          p.slug +
          ' on the old application before migration.',
      );
    let minutes = 0;
    const dates = new Map<string, number>();
    for (const log of folded.logs) {
      if (
        !log.id ||
        !log.revision ||
        !log.ticket.startsWith(`${p.key}-`) ||
        !Number.isSafeInteger(log.minutes) ||
        log.minutes < 1 ||
        log.minutes > (log.source === 'timer' ? 1_000_000 : 1440) ||
        !validDate(log.date)
      )
        reject(`Invalid historical worklog in ${p.slug}`);
      validZone(log.timezone);
      if (log.intervals) {
        for (const interval of log.intervals) {
          const start = Date.parse(interval.start),
            end = Date.parse(interval.end);
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            end < start ||
            end - start > 3660 * 86_400_000
          )
            reject(`Invalid or implausibly long historical interval in ${p.slug}`);
        }
      }
      minutes += log.minutes;
      worklogActors.set(log.actor, (worklogActors.get(log.actor) ?? 0) + log.minutes);
      for (const part of allocations(log, folded.timezone)) {
        dates.set(part.date, (dates.get(part.date) ?? 0) + part.minutes);
        byDate.set(part.date, (byDate.get(part.date) ?? 0) + part.minutes);
      }
    }
    assert.equal(
      [...dates.values()].reduce((a, b) => a + b, 0),
      minutes,
      'Per-day time totals must reconcile.',
    );
    total += minutes;
    results.push({
      id: p.id,
      slug: p.slug,
      key: p.key,
      archived: p.archived,
      tickets: ticketIds.size,
      attachments,
      activeWorklogs: folded.logs.length,
      worklogIds: folded.logs.map((l) => l.id).sort(),
      events: duplicates.size,
      totalMinutes: minutes,
      projectTimezone: folded.timezone,
      byDate: Object.fromEntries([...dates.entries()].sort()),
    });
  }
  return {
    catalog,
    historicalActors: [...historicalActors].sort(),
    worklogActors: Object.fromEntries([...worklogActors].sort()),
    results,
    total,
    byDate: Object.fromEntries([...byDate.entries()].sort()),
  };
}
function makeManifest(o: Options, catalog: Catalog): OrgManifest {
  const now = new Date().toISOString(),
    ownerId = randomUUID(),
    workspaceId = randomUUID();
  return {
    version: 3,
    id: randomUUID(),
    name: o.name,
    timezone: o.timezone,
    ownerId,
    users: [
      {
        id: ownerId,
        githubId: o.ownerGithubId,
        login: o.ownerLogin,
        name: o.ownerLogin,
        role: 'OWNER',
        status: 'ACTIVE',
        authVersion: 1,
        createdAt: now,
        ...(o.ownerLegacyActor ? { legacyActor: o.ownerLegacyActor } : {}),
      },
    ],
    workspaces: [
      {
        id: workspaceId,
        slug: 'default',
        name: 'Default',
        description: 'Migrated v1.2 projects',
        archived: false,
        createdAt: now,
        createdBy: ownerId,
      },
    ],
    projectWorkspaces: Object.fromEntries(catalog.projects.map((p) => [p.id, workspaceId])),
    grants: [],
    teams: [],
    memberships: [],
    credentials: [],
    receipts: {},
    createdAt: now,
  };
}
function audit(
  manifest: OrgManifest,
  o: Options,
  source: Inventory,
): { path: string; body: string } {
  const event: AuditEvent = {
    id: randomUUID(),
    at: manifest.createdAt,
    actor: manifest.ownerId,
    action: 'organization.migration',
    target: manifest.id,
    detail:
      'v1.2 export ' +
      source.digest +
      (o.ownerLegacyActor
        ? `; Explicit owner legacy mapping: ${o.ownerLegacyActor}`
        : '; No legacy identity mapping'),
  };
  return {
    path: `organization/audit/${event.at.slice(0, 7)}/${event.id}.json`,
    body: json(event),
  };
}
function writeNew(root: string, path: string, data: Buffer | string) {
  const target = join(root, assertSafePath(path));
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
}

function verifyCopy(original: Inventory, output: Inventory, options: Options, catalog: Catalog) {
  const retained = output.entries.filter((e) => !e.path.startsWith('organization/'));
  assert.deepEqual(retained, original.entries, 'Migrated data files differ from original export.');
  const manifest = validateManifest(JSON.parse(text(output.files, MANIFEST)), catalog);
  const expected = makeManifest(options, catalog);
  const owner = manifest.users?.[0],
    workspace = manifest.workspaces?.[0];
  if (
    !owner ||
    !workspace ||
    manifest.version !== 3 ||
    manifest.users.length !== 1 ||
    manifest.workspaces.length !== 1 ||
    manifest.ownerId !== owner.id ||
    owner.githubId !== options.ownerGithubId ||
    owner.login !== options.ownerLogin ||
    owner.legacyActor !== options.ownerLegacyActor ||
    owner.role !== 'OWNER' ||
    owner.status !== 'ACTIVE' ||
    owner.authVersion !== 1 ||
    manifest.name !== expected.name ||
    manifest.timezone !== expected.timezone ||
    workspace.createdBy !== owner.id ||
    workspace.archived ||
    workspace.slug !== 'default'
  )
    reject('Migrated owner/default workspace differs from the approved migration.');
  const empty = [manifest.grants, manifest.teams, manifest.memberships, manifest.credentials];
  if (
    !empty.every((x) => Array.isArray(x) && x.length === 0) ||
    !manifest.receipts ||
    Object.keys(manifest.receipts).length
  )
    reject('Migration must not introduce grants, teams, credentials or prior receipts.');
  assert.deepEqual(
    manifest.projectWorkspaces,
    Object.fromEntries(catalog.projects.map((p) => [p.id, workspace.id])),
    'Project-to-workspace mapping changed.',
  );
  const audits = output.entries.filter((e) => e.path.startsWith('organization/audit/'));
  if (audits.length !== 1 || output.entries.length !== original.entries.length + 2)
    reject('Unexpected organization files in migration output.');
  const recorded = JSON.parse(text(output.files, audits[0]?.path ?? ''));
  if (
    recorded.action !== 'organization.migration' ||
    recorded.target !== manifest.id ||
    recorded.actor !== owner.id ||
    !String(recorded.detail).includes(original.digest)
  )
    reject('Migration audit does not match source and owner.');
  return manifest;
}

export async function migrateOrganization(o: Options) {
  validateOptions(o);
  const input = directory(resolve(o.input));
  const out = o.output === undefined ? undefined : outputPath(o.output, o.mode);
  if (out) assertOutside(input, out);
  const source = inventory(input);
  const inspected = await inspect(source);
  const planned = validateManifest(makeManifest(o, inspected.catalog), inspected.catalog);
  const stablePrefix = actorId(planned.users[0] as OrgManifest['users'][number]).replace(
    o.ownerGithubId,
    '',
  );
  const reserved = inspected.historicalActors.find(
    (a) => a.startsWith(stablePrefix) && /^[0-9]+$/.test(a.slice(stablePrefix.length)),
  );
  if (reserved)
    reject(`Historical actor collides with v1.3 reserved identity namespace: ${reserved}`);
  if (o.ownerLegacyActor && !inspected.historicalActors.includes(o.ownerLegacyActor))
    reject('Explicit legacy actor is not present in this export; review identity mapping.');
  if (o.mode !== 'dry-run' && !out) reject('Output is required.');
  let manifest = planned;
  if (out && o.mode === 'validate')
    manifest = verifyCopy(source, inventory(out), o, inspected.catalog);
  if (out && o.mode === 'copy') {
    const staging = mkdtempSync(join(dirname(out), '.clara-org-stage-'));
    try {
      for (const [path, data] of source.files) writeNew(staging, path, data);
      writeNew(staging, MANIFEST, json(planned));
      const event = audit(planned, o, source);
      writeNew(staging, event.path, event.body);
      manifest = verifyCopy(source, inventory(staging), o, inspected.catalog);
      assert.equal(
        inventory(input).digest,
        source.digest,
        'Input changed during migration; retry from a frozen export.',
      );
      if (existsSync(out)) reject('Output appeared during migration; refusing to overwrite.');
      renameSync(staging, out);
    } finally {
      if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    }
  }
  return {
    mode: o.mode,
    sourceDigest: source.digest,
    fileCount: source.entries.length,
    originalBytes: source.bytes,
    projectCount: inspected.catalog.projects.length,
    projects: inspected.results,
    totalMinutes: inspected.total,
    totalsByProjectLocalDate: inspected.byDate,
    worklogMinutesByLegacyActor: inspected.worklogActors,
    legacyActorsNeedingReview: inspected.historicalActors.filter(
      (a) => a !== o.ownerLegacyActor && !a.startsWith('agent:') && a !== 'system',
    ),
    explicitLegacyOwnerMapping: o.ownerLegacyActor ?? null,
    plannedOrganization: {
      name: manifest.name,
      timezone: manifest.timezone,
      workspace: 'Default',
      ownerGithubId: o.ownerGithubId,
      ownerLogin: o.ownerLogin,
      newGrants: 0,
    },
    byteManifest: source.entries,
    originalFilesVerified: o.mode !== 'dry-run',
    note: 'Offline only. No GitHub requests or production changes. Keep report private; owner identity/legacy mapping require operator verification.',
  };
}
