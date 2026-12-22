/**
 * Reading a board. The config must be readable; any other file that cannot be read becomes a
 * problem on the board and the rest still loads, so one bad merge never locks a team out.
 * `clara doctor` reports the problems and says how to fix each.
 *
 * Files are read side by side in chunks and, given a cache, a file whose storage tag has not
 * changed is not read or parsed again. Every record is frozen: operations copy, never mutate.
 * A cache can be kept between processes as plain JSON (`cachedFiles`, `restoreBoardCache`);
 * the CLI keeps one per board (D-042).
 */
import { fail, isClaraError } from '../errors.js';
import { parseConfig, parseView } from '../format/config.js';
import {
  AGENTS_DIR,
  ARCHIVE_DIR,
  CONFIG_PATH,
  nameIn,
  RELEASES_DIR,
  SPRINTS_DIR,
  TICKETS_DIR,
  VIEWS_DIR,
} from '../format/paths.js';
import { parseAgent, parseRelease, parseSprint } from '../format/records.js';
import { parseTicket } from '../format/ticket.js';
import type { LogCache } from '../log/log.js';
import type { Board } from '../model/board.js';
import { splitTicketId } from '../model/ids.js';
import type {
  AgentProfile,
  Config,
  FileProblem,
  Release,
  Sprint,
  Ticket,
  View,
} from '../model/types.js';
import type { Storage, StorageEntry } from '../storage/types.js';
import { FORMAT_VERSION } from '../version.js';

/** How many files are read at once. */
const CHUNK = 64;

/** What reading one file gave: a record, or the problem that kept it off the board. */
export type Parsed = { ok: true; value: unknown } | { ok: false; problem: FileProblem };

/**
 * What a board remembers between loads: parsed files by path and tag, and the log. Each load
 * forgets the files that are no longer on the board.
 */
export interface BoardCache {
  files: Map<string, { tag: string; parsed: Parsed }>;
  log: LogCache;
}

export function createBoardCache(): BoardCache {
  return { files: new Map(), log: new Map() };
}

/** One parsed file as a cache keeps it between processes. */
export type CachedFile = [path: string, tag: string, parsed: Parsed];

/** The parsed files of a cache, by path, as plain data that JSON keeps exactly. */
export function cachedFiles(cache: BoardCache): CachedFile[] {
  return [...cache.files]
    .map(([path, { tag, parsed }]): CachedFile => [path, tag, parsed])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isParsed(value: unknown): value is Parsed {
  if (!isObject(value)) return false;
  if (value.ok === true) return isObject(value.value);
  const problem = value.problem;
  return (
    value.ok === false &&
    isObject(problem) &&
    isText(problem.path) &&
    isText(problem.message) &&
    isText(problem.hint)
  );
}

/**
 * A cache holding the files `cachedFiles` gave, or nothing when `files` is not a list of
 * them. Records are frozen again, as freshly parsed ones are. The data is trusted to be what
 * `cachedFiles` wrote: keep it where only this person can write.
 */
export function restoreBoardCache(files: unknown): BoardCache | undefined {
  if (!Array.isArray(files)) return undefined;
  const cache = createBoardCache();
  for (const file of files as unknown[]) {
    if (!Array.isArray(file) || file.length !== 3) return undefined;
    const [path, tag, parsed] = file as unknown[];
    if (!isText(path) || !isText(tag) || !isParsed(parsed)) return undefined;
    if (parsed.ok) freezeRecord(parsed.value as object);
    cache.files.set(path, { tag, parsed });
  }
  return cache;
}

interface Kind<T> {
  dir: string;
  extension: string;
  parse(text: string): T;
  /** The name the file's own content gives the record, checked against the file name. */
  nameOf(record: T): string;
}

const TICKETS: Kind<Ticket> = {
  dir: TICKETS_DIR,
  extension: '.md',
  parse: parseTicket,
  nameOf: (ticket) => ticket.id,
};
const ARCHIVED: Kind<Ticket> = { ...TICKETS, dir: ARCHIVE_DIR };
const SPRINTS: Kind<Sprint> = {
  dir: SPRINTS_DIR,
  extension: '.md',
  parse: parseSprint,
  nameOf: (sprint) => sprint.id,
};
const RELEASES: Kind<Release> = {
  dir: RELEASES_DIR,
  extension: '.md',
  parse: parseRelease,
  nameOf: (release) => release.id,
};
const AGENTS: Kind<AgentProfile> = {
  dir: AGENTS_DIR,
  extension: '.md',
  parse: parseAgent,
  nameOf: (agent) => agent.name,
};
const VIEWS: Kind<View> = {
  dir: VIEWS_DIR,
  extension: '.json',
  parse: parseView,
  nameOf: (view) => view.name,
};

function freezeRecord<T extends object>(record: T): T {
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) Object.freeze(value);
    else if (value !== null && typeof value === 'object') Object.freeze(value);
  }
  return Object.freeze(record);
}

function parseFile<T extends object>(kind: Kind<T>, path: string, text: string): Parsed {
  const name = nameIn(path, kind.dir, kind.extension) as string;
  try {
    const record = kind.parse(text);
    const own = kind.nameOf(record);
    if (own !== name) {
      return {
        ok: false,
        problem: {
          path,
          message: `${path} holds ${own}, but its file name says ${name}.`,
          hint: `Rename the file to ${own}${kind.extension}, or correct the id inside it. \`clara doctor\` lists every such file.`,
        },
      };
    }
    return { ok: true, value: freezeRecord(record) };
  } catch (error) {
    if (!isClaraError(error)) throw error;
    return {
      ok: false,
      problem: { path, message: `${path}: ${error.message}`, hint: error.hint },
    };
  }
}

/** Reads and parses every record of one kind, reusing the cache where the tag is unchanged. */
async function loadKind<T extends object>(
  storage: Storage,
  kind: Kind<T>,
  entries: readonly StorageEntry[],
  cache: BoardCache | undefined,
  problems: FileProblem[],
  tags: Map<string, string>,
): Promise<Map<string, T>> {
  const wanted = entries.filter((entry) => nameIn(entry.path, kind.dir, kind.extension));
  const results: (Parsed | undefined)[] = [];
  for (let start = 0; start < wanted.length; start += CHUNK) {
    const chunk = wanted.slice(start, start + CHUNK);
    const parsed = await Promise.all(
      chunk.map(async (entry) => {
        const known = cache?.files.get(entry.path);
        if (known && known.tag === entry.tag) {
          tags.set(entry.path, entry.tag);
          return known.parsed;
        }
        const file = await storage.read(entry.path);
        // Removed between the listing and the read: it is simply not on this board.
        if (file === null) return undefined;
        tags.set(entry.path, file.tag);
        const result = parseFile(kind, entry.path, file.content);
        cache?.files.set(entry.path, { tag: file.tag, parsed: result });
        return result;
      }),
    );
    results.push(...parsed);
  }
  const records = new Map<string, T>();
  for (const result of results) {
    if (result === undefined) continue;
    if (result.ok === true) {
      const record = result.value as T;
      records.set(kind.nameOf(record), record);
    } else {
      problems.push(result.problem);
    }
  }
  return records;
}

export interface LoadConfigOptions {
  /** Accept a board in an older format, for `clara migrate`, which upgrades it. */
  allowOlder?: boolean;
}

/** Reads `config.json`. Without it there is no board, so its problems are errors. */
export async function loadConfig(
  storage: Storage,
  options: LoadConfigOptions = {},
): Promise<{ config: Config; tag: string }> {
  const file = await storage.read(CONFIG_PATH);
  if (file === null) {
    throw fail(
      'NO_BOARD',
      'There is no Clara board here: .clara/config.json does not exist.',
      'Run `clara init` to set one up, or run Clara from the folder that holds .clara.',
    );
  }
  let config: Config;
  try {
    config = parseConfig(file.content);
  } catch (error) {
    if (isClaraError(error) && error.code === 'PARSE_ERROR') {
      throw fail('PARSE_ERROR', `.clara/config.json: ${error.message}`, error.hint, error.details);
    }
    throw error;
  }
  if (config.version < FORMAT_VERSION && options.allowOlder !== true) {
    throw fail(
      'MIGRATION_NEEDED',
      `The board uses format version ${config.version}; this Clara writes version ${FORMAT_VERSION}.`,
      'Run `clara migrate` to upgrade it. Commit first, so the change is easy to review.',
      { board: config.version, current: FORMAT_VERSION },
    );
  }
  return { config: freezeRecord(config), tag: file.tag };
}

/**
 * Reads the board at its current version. Records whose files cannot be read are left out
 * and listed in `problems`. A ticket in both `tickets/` and `archive/` stays live.
 */
export async function loadBoard(storage: Storage, cache?: BoardCache): Promise<Board> {
  const version = await storage.version();
  const { config, tag } = await loadConfig(storage);
  const tags = new Map<string, string>([[CONFIG_PATH, tag]]);
  const problems: FileProblem[] = [];
  const [ticketEntries, archiveEntries, sprintEntries, releaseEntries, agentEntries, viewEntries] =
    await Promise.all(
      [TICKETS_DIR, ARCHIVE_DIR, SPRINTS_DIR, RELEASES_DIR, AGENTS_DIR, VIEWS_DIR].map((dir) =>
        storage.list(dir),
      ),
    );
  const all = (await Promise.all([
    loadKind(storage, TICKETS, ticketEntries as StorageEntry[], cache, problems, tags),
    loadKind(storage, ARCHIVED, archiveEntries as StorageEntry[], cache, problems, tags),
    loadKind(storage, SPRINTS, sprintEntries as StorageEntry[], cache, problems, tags),
    loadKind(storage, RELEASES, releaseEntries as StorageEntry[], cache, problems, tags),
    loadKind(storage, AGENTS, agentEntries as StorageEntry[], cache, problems, tags),
    loadKind(storage, VIEWS, viewEntries as StorageEntry[], cache, problems, tags),
  ])) as [
    Map<string, Ticket>,
    Map<string, Ticket>,
    Map<string, Sprint>,
    Map<string, Release>,
    Map<string, AgentProfile>,
    Map<string, View>,
  ];
  const [tickets, archived, sprints, releases, agents, views] = all;

  // A ticket of another project is left off the board, so it is not listed, and its number
  // does not push this board's numbers up (M1 review: OPS-900 made the next ticket GEN-901).
  for (const [map, dir] of [
    [tickets, TICKETS_DIR],
    [archived, ARCHIVE_DIR],
  ] as const) {
    for (const id of [...map.keys()]) {
      const key = splitTicketId(id)?.key;
      if (key === config.key) continue;
      map.delete(id);
      problems.push({
        path: `${dir}/${id}.md`,
        message: `${id} belongs to project ${String(key)}, but this board is ${config.key}.`,
        hint: `Move the file to the board of ${String(key)}. To keep it here, give it a free ${config.key} number in its file name and in its id.`,
      });
    }
  }
  for (const id of archived.keys()) {
    if (!tickets.has(id)) continue;
    archived.delete(id);
    problems.push({
      path: `${ARCHIVE_DIR}/${id}.md`,
      message: `${id} is both live and archived.`,
      hint: `Delete one of tickets/${id}.md and archive/${id}.md, then run \`clara doctor\`.`,
    });
  }
  problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Every file of the board is in `tags`, so anything else in the cache has been removed.
  if (cache !== undefined) {
    for (const path of cache.files.keys()) if (!tags.has(path)) cache.files.delete(path);
  }
  return { version, config, tickets, archived, sprints, releases, agents, views, problems, tags };
}

/** A board with nothing on it yet, for `project.init`, which runs before there is a board. */
export function emptyBoard(version: string, config: Config): Board {
  return {
    version,
    config,
    tickets: new Map(),
    archived: new Map(),
    sprints: new Map(),
    releases: new Map(),
    agents: new Map(),
    views: new Map(),
    problems: [],
    tags: new Map(),
  };
}
