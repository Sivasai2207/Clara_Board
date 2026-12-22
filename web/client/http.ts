/**
 * The client over HTTP, for a page `clara serve` (or an app that embeds Clara) serves: every
 * operation at `POST <base>api/ops/<name>`, and the board's changes from `GET <base>api/events`
 * (docs/REST.md). The key goes in its own header on every request, never in a URL.
 */
import { KEY_HEADER } from './key.js';
import { sseParser } from './sse.js';
import {
  type Answer,
  type BoardProblem,
  type BoardValue,
  CallError,
  type ClaraClient,
  type Follower,
  type Following,
  type Home,
  type Patch,
  type ProjectCard,
  type Session,
} from './types.js';

export interface HttpOptions {
  /** Where the API lives, ending in `/`: the page's own folder for `clara serve`. */
  base: string;
  key: string | undefined;
  project?: string;
  organization?: boolean;
  fetch?: typeof fetch;
  /** Waits between tries to reconnect, in milliseconds; the last repeats. */
  backoff?: readonly number[];
  setTimeout?: (run: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

const BACKOFF = [250, 1000, 2000, 5000, 10000] as const;

const OFFLINE = () =>
  new CallError(
    'OFFLINE',
    'Clara’s server is not answering.',
    'Check that `clara serve` is still running in the terminal, then try again.',
    0,
  );

interface Body {
  ok?: boolean;
  value?: unknown;
  version?: string;
  changed?: boolean;
  events?: string[];
  warnings?: string[];
  error?: { code?: string; message?: string; hint?: string };
}

function refusal(status: number, body: Body | undefined): CallError {
  const error = body?.error;
  return new CallError(
    error?.code ?? 'INTERNAL',
    error?.message ?? `Clara’s server answered ${status}.`,
    error?.hint ?? 'Try again. If it keeps happening, the terminal running `clara serve` says why.',
    status,
  );
}

export function httpClient(options: HttpOptions): ClaraClient {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const later = options.setTimeout ?? ((run, ms) => globalThis.setTimeout(run, ms));
  const cancel =
    options.clearTimeout ??
    ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const backoff = options.backoff ?? BACKOFF;
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    ...extra,
    ...(options.key === undefined ? {} : { [KEY_HEADER]: options.key }),
    ...(options.project ? { 'X-Clara-Project': options.project } : {}),
  });

  async function request(path: string, init: RequestInit): Promise<Body> {
    let response: Response;
    try {
      response = await doFetch(`${options.base}${path}`, init);
    } catch {
      throw OFFLINE();
    }
    let body: Body | undefined;
    try {
      body = (await response.json()) as Body;
    } catch {
      body = undefined;
    }
    if (!response.ok || body?.ok !== true) throw refusal(response.status, body);
    return body;
  }

  const attachments = new Map<string, Promise<string>>();

  async function fetchAttachment(path: string): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(`${options.base}api/${path}`, { headers: headers() });
    } catch {
      throw OFFLINE();
    }
    if (!response.ok) {
      let body: Body | undefined;
      try {
        body = (await response.json()) as Body;
      } catch {
        body = undefined;
      }
      throw refusal(response.status, body);
    }
    return URL.createObjectURL(await response.blob());
  }

  return {
    async session() {
      const body = await request('api/session', { headers: headers(), cache: 'no-store' });
      return body.value as Session;
    },

    attachment(path: string) {
      // An attachment never changes once saved (a new one gets a new name), so each is fetched
      // once per page. It is fetched rather than given to <img> as an address, because the key
      // goes in a header and an image cannot send one; the bytes come back as a blob: address.
      let url = attachments.get(path);
      if (url === undefined) {
        url = fetchAttachment(path);
        attachments.set(path, url);
        url.catch(() => attachments.delete(path));
      }
      return url;
    },

    async home() {
      const body = await request('api/home', { headers: headers(), cache: 'no-store' });
      return body.value as Home;
    },

    async projects() {
      const body = await request('api/projects', { headers: headers(), cache: 'no-store' });
      return body.value as ProjectCard[];
    },

    async openProject(board: string) {
      const body = await request('api/projects/open', {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ board }),
        cache: 'no-store',
      });
      return body.value as { link: string };
    },

    async call<T>(name: string, input: Record<string, unknown> = {}): Promise<Answer<T>> {
      const body = await request(`api/ops/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(input),
        cache: 'no-store',
      });
      return {
        value: body.value as T,
        version: body.version ?? '',
        changed: body.changed ?? false,
        events: body.events ?? [],
        warnings: body.warnings ?? [],
      };
    },

    follow(follower: Follower): Following {
      let closed = false;
      let tries = 0;
      let timer: unknown;
      let controller: AbortController | undefined;

      const current = (mine: AbortController) =>
        !closed && mine === controller && !mine.signal.aborted;
      const retry = (mine: AbortController) => {
        if (!current(mine)) return;
        follower.connection('offline');
        const wait = backoff[Math.min(tries, backoff.length - 1)] ?? 1000;
        tries++;
        timer = later(() => {
          if (current(mine)) void open();
        }, wait);
      };

      async function open(): Promise<void> {
        if (closed) return;
        controller = new AbortController();
        const mine = controller;
        let response: Response;
        try {
          response = await doFetch(`${options.base}api/events`, {
            headers: headers({ Accept: 'text/event-stream' }),
            signal: mine.signal,
            cache: 'no-store',
          });
        } catch {
          retry(mine);
          return;
        }
        if (!current(mine)) return;
        if (options.organization && [401, 403, 404].includes(response.status)) {
          // Fresh authorization refused this project. Destroy previous DOM/store on scope exit.
          location.replace('/#/workspaces');
          follower.connection('locked');
          return;
        }
        if (response.status === 401 || response.status === 403) {
          // Trying again cannot help: the key is not this server's.
          follower.connection('locked');
          return;
        }
        if (!response.ok || response.body === null) {
          retry(mine);
          return;
        }
        /** The server ended this stream on purpose and asked for another (D-139). */
        let again = false;
        const parser = sseParser((event, data) => {
          if (!current(mine)) return;
          if (event === 'again') {
            again = true;
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(data);
          } catch {
            return;
          }
          if (event === 'board') {
            tries = 0;
            follower.board(parsed as BoardValue);
            if (current(mine)) follower.connection('live');
          } else if (event === 'patch') follower.patch(parsed as Patch);
          else if (event === 'problem') follower.problem(parsed as BoardProblem);
        });
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || !current(mine)) break;
            parser.push(value);
          }
        } catch {
          // The stream broke; the reconnect below starts again from a whole board.
        }
        if (!current(mine)) return;
        if (again) {
          tries = 0;
          timer = later(() => {
            if (current(mine)) void open();
          }, 0);
        } else retry(mine);
      }

      follower.connection('connecting');
      void open();
      return {
        reconnect() {
          if (closed) return;
          controller?.abort();
          cancel(timer);
          follower.connection('connecting');
          void open();
        },
        close() {
          closed = true;
          cancel(timer);
          controller?.abort();
        },
      };
    },
  };
}
