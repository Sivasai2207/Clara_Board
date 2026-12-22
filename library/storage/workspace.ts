/** Hosted workspace catalog. A single Git ref is the transaction boundary for both the
 * catalog and board files; the existing storage adapter supplies compare-and-swap. */
import { z } from 'zod';
import type { Env } from '../env.js';
import { fail, isClaraError } from '../errors.js';
import { parseConfig, serializeConfig } from '../format/config.js';
import { loadLog } from '../log/log.js';
import { execute } from '../ops/engine.js';
import { projectInit } from '../ops/project.js';
import { timeSettings } from '../ops/time.js';
import { foldTime } from '../time/model.js';
import { memoryStorage } from './memory.js';
import { assertSafePath } from './paths.js';
import type { Change, Storage } from './types.js';

export const CATALOG = 'workspace.json';
const slugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);
const keySchema = z.string().regex(/^[A-Z][A-Z0-9]{1,7}$/);
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (s) =>
      ![...s].some((char) => char.charCodeAt(0) < 32 || char === '�') &&
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s),
  );
const requestSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const tzSchema = z
  .string()
  .max(100)
  .refine((s) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: s });
      return true;
    } catch {
      return false;
    }
  });
const projectSchema = z.strictObject({
  id: z.uuid(),
  slug: slugSchema,
  name: nameSchema,
  key: keySchema,
  archived: z.boolean(),
  createdAt: z.iso.datetime(),
  revision: z.number().int().positive(),
});
const catalogBase = z.strictObject({
  version: z.literal(1),
  projects: z.array(projectSchema).max(100),
  requests: z
    .array(
      z.strictObject({
        id: requestSchema,
        fingerprint: z.string().max(500),
        project: slugSchema,
      }),
    )
    .max(10000),
});
const catalogShape = (keys: ('id' | 'slug' | 'key')[]) =>
  catalogBase.refine(
    (c) =>
      keys.every(
        (k) =>
          new Set(c.projects.map((p) => p[k as 'id' | 'slug' | 'key'])).size === c.projects.length,
      ) &&
      new Set(c.requests.map((r) => r.id)).size === c.requests.length &&
      c.requests.every((r) => c.projects.some((p) => p.slug === r.project)),
  );
const catalogSchema = catalogShape(['id', 'slug', 'key']);
const orgCatalogSchema = catalogShape(['id', 'slug']);
export type HostedProject = z.infer<typeof projectSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
const empty = (): Catalog => ({ version: 1, projects: [], requests: [] });
const bad = (message: string): never => {
  throw fail('INVALID_INPUT', message, 'Check the project details and retry.');
};
const conflict = (message: string): never => {
  throw fail('CONFLICT', message, 'Refresh the workspace and try again.');
};
function valid<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    return bad(
      'Invalid workspace request. ' +
        result.error.issues
          .map((i) => i.path.join('.') + ' ' + i.message)
          .join('; ')
          .slice(0, 200),
    );
  return result.data;
}
const reserved = new Set(['api', 'assets', 'projects', 'workspace', 'auth', 'mcp', 'new', 'admin']);
export function projectRoot(slug: string): string {
  if (!slugSchema.safeParse(slug).success || reserved.has(slug))
    return bad('Invalid project identifier.');
  return `projects/${slug}/.clara`;
}
export async function readCatalog(
  storage: Storage,
  allowDuplicateKeys = false,
): Promise<Catalog | null> {
  const file = await storage.read(CATALOG);
  if (!file) return null;
  try {
    if (file.content.length > 3_000_000) throw Error();
    const c = (allowDuplicateKeys ? orgCatalogSchema : catalogSchema).parse(
      JSON.parse(file.content),
    );
    for (const p of c.projects) projectRoot(p.slug);
    return c;
  } catch {
    throw fail(
      'STORAGE_ERROR',
      'The workspace catalog is invalid.',
      'Restore a verified catalog backup; no data was changed.',
    );
  }
}
export function findProject(catalog: Catalog | null, slug: string): HostedProject {
  projectRoot(slug);
  const p = catalog?.projects.find((p) => p.slug === slug);
  if (!p)
    throw fail(
      'NOT_FOUND',
      'Project not found.',
      'Open the workspace and select an existing project.',
    );
  return p;
}
const text = (c: Catalog) => JSON.stringify(c, null, 2) + '\n';
/** Scoped reads use the dedicated GitHub subtree adapter. Before EVERY write, verify catalog
 * status and config identity at the same ref the operation read. CAS prevents an archive/write race. */
export function scopedStorage(
  root: Storage,
  board: Storage,
  project: HostedProject,
  reader = false,
): Storage {
  return {
    kind: board.kind,
    read: (p) => board.read(p),
    readBytes: (p) => board.readBytes(p),
    list: (p) => board.list(p),
    version: () => board.version(),
    ...(board.watch && { watch: board.watch.bind(board) }),
    async commit(changes, message, expectedVersion) {
      if (reader) throw fail('NO_ACCESS', 'This workspace is read-only.', 'Ask the owner.');
      const at = expectedVersion ?? (await board.version());
      if ((await root.version()) !== at) return conflict('The workspace changed.');
      const current = findProject(await readCatalog(root), project.slug);
      if (current.archived)
        throw fail(
          'NO_ACCESS',
          'This project is archived.',
          'Restore the project before changing it.',
        );
      if (current.id !== project.id || (await root.version()) !== at)
        return conflict('The workspace changed.');
      for (const change of changes) {
        assertSafePath(change.path);
        if (change.path === 'config.json') {
          if (change.type !== 'write' || typeof change.content !== 'string')
            return bad('The project config cannot be removed.');
          const config = parseConfig(change.content);
          if (config.key !== current.key || config.name !== current.name)
            return bad('Rename the project from the workspace; the key is immutable.');
        }
      }
      return board.commit(changes, message, at);
    },
  };
}
const createSchema = z.strictObject({
  name: nameSchema,
  key: keySchema,
  timezone: tzSchema.default('America/New_York'),
  request_id: requestSchema,
});
const changeSchema = z.strictObject({
  slug: slugSchema,
  revision: z.number().int().positive(),
  request_id: requestSchema,
  name: nameSchema.optional(),
});
export type Action = 'initialize' | 'create' | 'rename' | 'archive' | 'restore';

export async function mutateCatalog(
  root: Storage,
  boardFor: (slug: string) => Storage,
  env: Env,
  actor: string,
  action: Action,
  raw: unknown,
): Promise<Catalog> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const at = await root.version();
    let c = await readCatalog(root);
    const changes: Change[] = [];
    if (action === 'initialize') {
      valid(z.strictObject({}), raw);
      if (c) return c;
      if (
        (await root.read('.clara/config.json')) !== null ||
        (await root.list('projects')).length > 0
      )
        return bad('Existing board data needs a reviewed migration, not initialization.');
      c = empty();
    } else {
      if (!c)
        throw fail('NO_BOARD', 'Initialize the workspace first.', 'Open the workspace setup page.');
      const input = action === 'create' ? valid(createSchema, raw) : valid(changeSchema, raw);
      const fingerprint = JSON.stringify({ action, ...input });
      const seen = c.requests.find((r) => r.id === input.request_id);
      if (seen) {
        if (seen.fingerprint !== fingerprint)
          return bad('This request id was used for different details.');
        return c;
      }
      if (c.requests.length >= 10000)
        return bad('Workspace request history has reached its safety limit.');
      let project: HostedProject;
      if (action === 'create' && 'key' in input) {
        if (c.projects.length >= 100) return bad('This workspace already has 100 projects.');
        if (c.projects.some((p) => p.key === input.key))
          return bad('That project key is already used.');
        let slug = input.name
          .normalize('NFKD')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48)
          .replace(/-$/, '');
        if (!slug || reserved.has(slug)) slug = input.key.toLowerCase() + '-project';
        const base = slug;
        for (let n = 2; c.projects.some((p) => p.slug === slug); n++) slug = base + '-' + n;
        const prefix = projectRoot(slug);
        if ((await root.list(prefix)).length || (await root.read(prefix + '/config.json')))
          return bad('That project path already contains data.');
        project = {
          id: crypto.randomUUID(),
          slug,
          key: input.key,
          name: input.name,
          archived: false,
          createdAt: env.clock.now().toISOString(),
          revision: 1,
        };
        const storage = memoryStorage();
        const session = { storage, env };
        await execute(projectInit, session, actor, {
          key: input.key,
          name: input.name,
          people: [actor],
        });
        await execute(timeSettings, session, actor, {
          timezone: input.timezone,
          target: null,
          request_id: input.request_id,
        });
        for (const [path, content] of Object.entries(storage.snapshot()))
          changes.push({ type: 'write', path: prefix + '/' + path, content, ifTag: null });
        c.projects.push(project);
      } else if ('slug' in input && action !== 'create') {
        const old = findProject(c, input.slug);
        if (old.revision !== input.revision) return conflict('Project settings changed.');
        project = { ...old, revision: old.revision + 1 };
        const storage = boardFor(old.slug);
        if (action === 'rename') {
          if (old.archived) return bad('Restore this project before renaming.');
          if (!input.name) return bad('Enter a project name.');
          project.name = input.name;
          const config = await storage.read('config.json');
          if (!config)
            throw fail('STORAGE_ERROR', 'Project configuration missing.', 'Restore from backup.');
          changes.push({
            type: 'write',
            path: projectRoot(old.slug) + '/config.json',
            content: serializeConfig({ ...parseConfig(config.content), name: input.name }),
            ifTag: config.tag,
          });
        } else if (action === 'archive') {
          const log = await loadLog(storage);
          if (log.problems.length || foldTime(log.events).timers.length)
            return bad(
              'Resolve active or pending timers and any activity-log errors before archiving.',
            );
          project.archived = true;
        } else project.archived = false;
        c.projects = c.projects.map((p) => (p.id === old.id ? project : p));
      } else return bad('Invalid workspace operation.');
      c.requests.push({ id: input.request_id, fingerprint, project: project.slug });
    }
    const encoded = text(valid(catalogSchema, c));
    if (encoded.length > 3_000_000) return bad('Workspace catalog has reached its size limit.');
    changes.push({ type: 'write', path: CATALOG, content: encoded });
    try {
      await root.commit(changes, 'clara: workspace ' + action + ' (' + actor + ')', at);
      return c;
    } catch (e) {
      if (!isClaraError(e) || e.code !== 'CONFLICT' || attempt === 4) throw e;
    }
  }
  return conflict('The workspace changed too often.');
}
