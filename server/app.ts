/**
 * Clara over HTTP: every operation with the REST door at `POST /api/ops/<name>`, who is
 * calling at `GET /api/session`, the board's changes as they happen at `GET /api/events`, a
 * ticket's images at `GET /api/attachments/<id>/<name>`, and the web app's files. It knows
 * nothing of sockets or of Node, so the local server runs it and an app that embeds Clara can
 * mount it under a path of its own (C4.9).
 *
 * The local server adds its guards (`local`): the Host must be this machine, a write must come
 * from Clara's own page, and the API answers only a page that sends the key it printed. The
 * link carries the key after `#`, which a browser never sends to a server; the page keeps it
 * and sends it in a header of its own (`KEY_HEADER`).
 */
import { type Context, Hono } from 'hono';
import type { ApproveAnswer } from '../library/conductor/approve.js';
import { fail, isClaraError } from '../library/errors.js';
import { attachmentAdd, readAttachment } from '../library/ops/attachments.js';
import type { Result, Session } from '../library/ops/engine.js';
import { execute } from '../library/ops/engine.js';
import { findOperation } from '../library/ops/registry.js';
import { VERSION } from '../library/version.js';
import type { Assets } from './assets.js';
import {
  isJson,
  isLocalHost,
  isSameOrigin,
  isWrite,
  KEY_HEADER,
  REFUSALS,
  type Refusal,
  readBody,
  SECURITY_HEADERS,
  sameSecret,
  statusOf,
  UPLOAD_LIMIT,
} from './http.js';
import type { LiveBoard } from './live.js';

/** Who a request acts as, and on which board. */
export interface Caller {
  session: Session;
  /** Always a person: an agent works through MCP (D5). */
  actor: string;
}

export interface LocalGuard {
  /** The secret a page must send, from the link `clara serve` printed. */
  key: string;
  /** The port the server listens on, which the Host header must name. */
  port(): number;
}

export interface AppOptions {
  /** Who is calling and on which board. Throws a ClaraError to turn the request away. */
  caller(request: Request): Caller | Promise<Caller>;
  /** Hosted organization policy, never applied to local/legacy requests. */
  authorizeOperation?(caller: Caller, name: string, input: unknown): void;
  /** Do not expose raw storage paths or operation error internals in shared mode. */
  safeErrors?: boolean;
  filterOperation?(caller: Caller, name: string, value: unknown): unknown;
  /** The built web app. Without it, the API is served alone. */
  assets?: Assets;
  /** The board's changes as they happen, for `GET /api/events`. */
  live?: (caller: Caller) => LiveBoard;
  /** The local server's guards. An app that embeds Clara brings its own instead. */
  local?: LocalGuard;
  /** What the page says on every screen when the board is a simulation, as `clara demo`'s is. */
  simulation?: string;
  /**
   * On the hosted board, the repository it lives in and whether the caller is signed in, so
   * the page can offer to sign in or out (D-138).
   */
  account?(caller: Caller): {
    repo: string;
    signedIn: boolean;
    canChange?: false;
    hostedWorkspace?: boolean;
    archived?: boolean;
  };
  /**
   * Approves a ticket in place of the plain operation, landing the work in the checkout as
   * `clara approve` does (D-115). `clara serve` gives one; an app without a checkout, as the
   * hosted app, runs nothing, and leaves it out to approve only.
   */
  approve?(caller: Caller, input: unknown): Promise<ApproveAnswer>;
  /**
   * Opens a chat on a ticket in a terminal on this machine, in place of the plain operation,
   * which only gives the command (D-159). `clara serve` gives one on macOS; nothing else does.
   */
  openChat?(caller: Caller, input: unknown): Promise<Result<unknown>>;
  /**
   * Syncs the repository the board is in, pulling, committing the board and pushing, in place of
   * the plain operation, which only says how (D-165). `clara serve` gives one; the hosted and static boards do not.
   */
  pull?(caller: Caller, input: unknown): Promise<Result<unknown>>;
  /**
   * In workspace mode, the workspace's name and every project in it, for `GET /api/home` and
   * the web app's Home view (D13, 2). Left out, the route answers that there is no workspace.
   */
  home?: { name: string; read(caller: Caller): Promise<unknown> };
  /**
   * Every Clara project on this machine, for `GET /api/projects` and the Projects view, and
   * opening one of them, served by the same process, for `POST /api/projects/open` (D-166).
   * `clara serve` gives it; the hosted and static boards know of no other project.
   */
  projects?: {
    list(caller: Caller): Promise<unknown>;
    /** The link with the key to the board in `board`, which must be one `list` gives. */
    open(caller: Caller, board: string): Promise<{ link: string }>;
  };
  /**
   * The board's folder on this machine, for the brain's Open in Obsidian link. `clara serve`
   * gives it; the hosted and static boards, which are on no one's disk, do not.
   */
  folder?: string;
  /** Told of anything that escaped an operation and was not a ClaraError: a bug. */
  onBug?(error: unknown): void;
}

function refuse(c: Context, refusal: Refusal): Response {
  const { status, message, hint } = REFUSALS[refusal];
  if (c.req.path.startsWith('/api/')) {
    return c.json({ ok: false, error: { code: refusal, message, hint } }, status);
  }
  return c.text(`${message}\n${hint}\n`, status);
}

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const { local } = options;

  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.res.headers.set(name, value);
  });

  if (local !== undefined) {
    app.use(async (c, next) => {
      const host = c.req.header('host');
      if (!isLocalHost(host, local.port())) return refuse(c, 'HOST_NOT_LOCAL');
      if (isWrite(c.req.method) && !isSameOrigin(c.req.raw.headers, host as string)) {
        return refuse(c, 'CROSS_SITE');
      }
      if (c.req.path.startsWith('/api/')) {
        const held = c.req.header(KEY_HEADER);
        if (held === undefined) return refuse(c, 'NO_KEY');
        if (!sameSecret(held, local.key)) return refuse(c, 'WRONG_KEY');
      }
      return next();
    });
  }

  // A refusal from an operation, or from `caller`, carries its code and hint. Anything else
  // is a bug: whoever runs the server is told, and the page gets no details of it.
  const answerError = (error: Error, c: Context): Response => {
    if (isClaraError(error)) {
      const { code, message, hint, details } = error;
      if (options.safeErrors) {
        const unsafe = [
          'STORAGE_ERROR',
          'GITHUB_ERROR',
          'GIT_ERROR',
          'INTERNAL',
          'PARSE_ERROR',
        ].includes(code);
        const status = unsafe ? 503 : statusOf(error);
        return c.json(
          {
            ok: false,
            error: {
              code,
              message: unsafe
                ? 'Clara could not verify the project data.'
                : code === 'NO_ACCESS'
                  ? 'This action is not available to your account.'
                  : code === 'NOT_FOUND'
                    ? 'Not found.'
                    : message,
              hint: unsafe ? 'Retry or ask your administrator.' : hint,
            },
          },
          status as 400,
        );
      }
      return c.json({ ok: false, error: { code, message, hint, details } }, statusOf(error) as 400);
    }
    options.onBug?.(error);
    return c.json(
      {
        ok: false,
        error: {
          code: 'INTERNAL',
          message: 'Clara hit a bug and did not finish this.',
          hint: 'The terminal or log of the server running Clara shows what went wrong. Please report it.',
        },
      },
      500,
    );
  };
  app.onError(answerError);

  const api = new Hono();
  api.onError(answerError);
  api.use(async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });

  api.get('/session', async (c) => {
    const caller = await options.caller(c.req.raw);
    const { simulation } = options;
    return c.json({
      ok: true,
      value: {
        actor: caller.actor,
        version: VERSION,
        ...(simulation !== undefined && { simulation }),
        ...(options.account !== undefined && { account: options.account(caller) }),
        ...(options.home !== undefined && { workspace: options.home.name }),
        ...(options.projects !== undefined && { projects: true }),
        ...(options.folder !== undefined && { folder: options.folder }),
      },
    });
  });

  api.get('/home', async (c) => {
    const caller = await options.caller(c.req.raw);
    if (options.home === undefined) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_BOARD',
            message: 'This board is in no workspace, so there is no home of many projects.',
            hint: 'Run `clara init --workspace <folder>` in a repository to keep its board in one.',
          },
        },
        404,
      );
    }
    return c.json({ ok: true, value: await options.home.read(caller) });
  });

  const noProjects = (c: Context) =>
    c.json(
      {
        ok: false,
        error: {
          code: 'NOT_AVAILABLE',
          message: 'This board knows of no other project.',
          hint: 'Run `clara projects --open` on your machine to see every project there.',
        },
      },
      404,
    );

  api.get('/projects', async (c) => {
    if (options.projects === undefined) return noProjects(c);
    const caller = await options.caller(c.req.raw);
    return c.json({ ok: true, value: await options.projects.list(caller) });
  });

  api.post('/projects/open', async (c) => {
    if (options.projects === undefined) return noProjects(c);
    if (!isJson(c.req.header('content-type'))) return refuse(c, 'NOT_JSON');
    const text = await readBody(c.req.raw);
    if (text === undefined) return refuse(c, 'TOO_LARGE');
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      return refuse(c, 'BAD_JSON');
    }
    const board = (input as { board?: unknown } | null)?.board;
    if (typeof board !== 'string' || board === '') {
      throw fail('INVALID_INPUT', 'Say which project to open.', 'Send `{"board": <its folder>}`.');
    }
    const caller = await options.caller(c.req.raw);
    return c.json({ ok: true, value: await options.projects.open(caller, board) });
  });
  api.all('/projects/open', (c) => refuse(c, 'WRONG_METHOD'));

  api.post(
    '/ops/:name',
    async (c, next) => {
      if (!isJson(c.req.header('content-type'))) return refuse(c, 'NOT_JSON');
      return next();
    },
    async (c) => {
      // An image comes as base64 in JSON like any other input, so it passes every check a
      // write passes; only its operation may send a body that large.
      const upload = c.req.param('name') === attachmentAdd.name;
      const text = await readBody(c.req.raw, upload ? UPLOAD_LIMIT : undefined);
      if (text === undefined) return refuse(c, upload ? 'IMAGE_TOO_LARGE' : 'TOO_LARGE');
      const operation = findOperation(c.req.param('name'));
      if (operation === undefined || !operation.doors.includes('rest')) {
        return refuse(c, 'NO_OPERATION');
      }
      let input: unknown;
      try {
        input = JSON.parse(text);
      } catch {
        return refuse(c, 'BAD_JSON');
      }
      const caller = await options.caller(c.req.raw);
      options.authorizeOperation?.(caller, operation.name, input);
      const account = options.account?.(caller);
      if (account?.hostedWorkspace && account.canChange === false && !operation.readOnly)
        throw fail(
          'NO_ACCESS',
          'This project is read-only.',
          'Restore the project or sign in with write access.',
        );
      const result =
        operation.name === 'ticket.approve' && options.approve !== undefined
          ? await options.approve(caller, input)
          : operation.name === 'session.open' && options.openChat !== undefined
            ? await options.openChat(caller, input)
            : operation.name === 'brain.pull' && options.pull !== undefined
              ? await options.pull(caller, input)
              : await execute(operation, caller.session, caller.actor, input);
      return c.json({
        ok: true,
        value: options.filterOperation
          ? options.filterOperation(caller, operation.name, result.value)
          : result.value,
        version: result.version,
        changed: result.changed,
        events: result.events.map((event) => event.id),
        warnings: result.warnings,
      });
    },
  );
  api.all('/ops/:name', (c) => refuse(c, 'WRONG_METHOD'));

  // An attachment, for whoever may read the board. The type sent is the one its bytes were
  // checked to be, never one taken from its name, and the browser is told not to guess.
  api.get('/attachments/:id/:name', async (c) => {
    const caller = await options.caller(c.req.raw);
    const name = c.req.param('name');
    const { bytes, type } = await readAttachment(caller.session.storage, c.req.param('id'), name);
    c.header('Content-Type', type);
    c.header('Content-Disposition', `inline; filename="${name}"`);
    c.header('Content-Length', String(bytes.byteLength));
    return c.body(bytes as Uint8Array<ArrayBuffer>);
  });

  if (options.live !== undefined) {
    const live = options.live;
    api.get('/events', async (c) => live(await options.caller(c.req.raw)).stream(c.req.raw));
  }

  app.route('/api', api);

  const assets = options.assets;
  app.on(['GET', 'HEAD'], '*', (c) => {
    const asset = assets?.get(c.req.path === '/' ? '/index.html' : c.req.path);
    if (assets === undefined && c.req.path === '/') {
      return c.text(
        'The web app is not built.\nRun `npm run build` in the Clara repository, or install Clara from npm.\n',
        503,
      );
    }
    if (asset === undefined) return c.text('Not found.\n', 404);
    c.header('ETag', asset.etag);
    c.header('Cache-Control', asset.immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (c.req.header('if-none-match') === asset.etag) return c.body(null, 304);
    c.header('Content-Type', asset.type);
    return c.body(asset.body as Uint8Array<ArrayBuffer>);
  });

  return app;
}
