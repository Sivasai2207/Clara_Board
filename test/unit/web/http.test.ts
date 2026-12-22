/** The web client over HTTP, against a fetch that answers as `clara serve` does. */
import { describe, expect, it, vi } from 'vitest';
import { httpClient } from '../../../web/client/http.js';
import { KEY_HEADER } from '../../../web/client/key.js';
import { CallError, type Connection } from '../../../web/client/types.js';

const BOARD = {
  version: 'v1',
  tickets: [],
  sprints: [],
  releases: [],
  agents: [],
  views: [],
  problems: [],
  config: {},
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A stream that sends the given chunks, then ends, or stays open when `hold` is set. */
function stream(chunks: string[], hold = false): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      if (!hold) controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function timers() {
  const queue: { run: () => void; ms: number }[] = [];
  return {
    queue,
    setTimeout: (run: () => void, ms: number) => {
      const handle = { run, ms };
      queue.push(handle);
      return handle;
    },
    clearTimeout: (handle: unknown) => {
      const at = queue.indexOf(handle as (typeof queue)[number]);
      if (at !== -1) queue.splice(at, 1);
    },
    next() {
      const handle = queue.shift();
      handle?.run();
      return handle?.ms;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('httpClient.call', () => {
  it('posts the input as JSON with the key in its header, and reads the answer', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const client = httpClient({
      base: 'http://127.0.0.1:7777/',
      key: 'k'.repeat(43),
      fetch: async (url, init) => {
        seen.push({ url: String(url), init: init ?? {} });
        return json(200, {
          ok: true,
          value: { ticket: { id: 'CLA-1' } },
          version: 'v2',
          changed: true,
          events: ['01KAAAAAAAAAAAAAAAAAAAAAAA'],
          warnings: ['heads up'],
        });
      },
    });
    const answer = await client.call<{ ticket: { id: string } }>('ticket.create', { title: 'Hi' });
    expect(answer).toEqual({
      value: { ticket: { id: 'CLA-1' } },
      version: 'v2',
      changed: true,
      events: ['01KAAAAAAAAAAAAAAAAAAAAAAA'],
      warnings: ['heads up'],
    });
    expect(seen[0]?.url).toBe('http://127.0.0.1:7777/api/ops/ticket.create');
    expect(seen[0]?.init.method).toBe('POST');
    const headers = seen[0]?.init.headers as Record<string, string>;
    expect(headers[KEY_HEADER]).toBe('k'.repeat(43));
    expect(headers['Content-Type']).toBe('application/json');
    expect(seen[0]?.init.body).toBe('{"title":"Hi"}');
    expect(seen[0]?.url).not.toContain('k'.repeat(43));
  });

  it('turns a refusal into an error with Clara’s message and hint', async () => {
    const client = httpClient({
      base: '/',
      key: undefined,
      fetch: async () =>
        json(409, {
          ok: false,
          error: {
            code: 'CLAIMED',
            message: 'Someone else claimed CLA-12.',
            hint: 'Pick another.',
          },
        }),
    });
    const error = await client.call('ticket.claim', { id: 'CLA-12' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallError);
    expect(error).toMatchObject({
      code: 'CLAIMED',
      message: 'Someone else claimed CLA-12.',
      hint: 'Pick another.',
      status: 409,
    });
  });

  it('explains a server that does not answer, and one that answers nonsense', async () => {
    const down = httpClient({
      base: '/',
      key: undefined,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(await down.call('board.get').catch((e: unknown) => e)).toMatchObject({
      code: 'OFFLINE',
      status: 0,
    });
    const odd = httpClient({
      base: '/',
      key: undefined,
      fetch: async () => new Response('<html>', { status: 502 }),
    });
    const error = (await odd.call('board.get').catch((e: unknown) => e)) as CallError;
    expect(error.code).toBe('INTERNAL');
    expect(error.status).toBe(502);
    expect(error.hint).not.toBe('');
  });

  it('reads the session', async () => {
    const client = httpClient({
      base: '/',
      key: 'x'.repeat(20),
      fetch: async () => json(200, { ok: true, value: { actor: 'ada', version: '0.1.0' } }),
    });
    expect(await client.session()).toEqual({ actor: 'ada', version: '0.1.0' });
  });

  it('gives an empty input and fills what the server leaves out', async () => {
    const client = httpClient({
      base: '/',
      key: undefined,
      fetch: async (_url, init) => json(200, { ok: true, value: init?.body }),
    });
    expect(await client.call('board.get')).toEqual({
      value: '{}',
      version: '',
      changed: false,
      events: [],
      warnings: [],
    });
  });
});

describe('httpClient.follow', () => {
  it('follows the board live and passes on patches and problems', async () => {
    const states: Connection[] = [];
    const seen: string[] = [];
    const client = httpClient({
      base: '/',
      key: 'x'.repeat(20),
      fetch: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers[KEY_HEADER]).toBe('x'.repeat(20));
        return stream(
          [
            `event: board\ndata: ${JSON.stringify(BOARD)}\n\n`,
            ': heartbeat\n\n',
            'event: patch\ndata: {"from":"v1","to":"v2","tickets":[],"removed":[],"events":[]}\n\n',
            'event: problem\ndata: {"code":"GONE","message":"m","hint":"h"}\n\n',
            'event: patch\ndata: not json\n\n',
          ],
          true,
        );
      },
    });
    const following = client.follow({
      board: (board) => seen.push(`board ${board.version}`),
      patch: (patch) => seen.push(`patch ${patch.to}`),
      problem: (problem) => seen.push(`problem ${problem.code}`),
      connection: (state) => states.push(state),
    });
    await settle();
    expect(seen).toEqual(['board v1', 'patch v2', 'problem GONE']);
    expect(states).toEqual(['connecting', 'live']);
    following.close();
  });

  it('ignores already queued frames from a stream superseded by a reconnect', async () => {
    let old!: ReadableStreamDefaultController<Uint8Array>;
    let calls = 0;
    const seen: string[] = [];
    const client = httpClient({
      base: '/',
      key: undefined,
      fetch: async () =>
        ++calls === 1
          ? new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  old = controller;
                },
              }),
            )
          : stream(
              [`event: board\ndata: ${JSON.stringify({ ...BOARD, version: 'new' })}\n\n`],
              true,
            ),
    });
    const follow = client.follow({
      board: (b) => seen.push(b.version),
      patch: (p) => seen.push(p.to),
      problem: (p) => seen.push(p.code),
      connection() {},
    });
    await settle();
    follow.reconnect();
    await settle();
    // This decoder deliberately delivers a frame that was already queued when aborted.
    old.enqueue(new TextEncoder().encode(`event: board\ndata: ${JSON.stringify(BOARD)}\n\n`));
    old.close();
    await settle();
    expect(seen).toEqual(['new']);
    follow.close();
  });

  it.each([401, 403, 404])(
    'uses only current authorization: a superseded %s cannot redirect; current denial must',
    async (status) => {
      const resolveFetch: ((r: Response) => void)[] = [];
      const states: Connection[] = [],
        boards: string[] = [],
        redirect = vi.fn();
      vi.stubGlobal('location', { replace: redirect });
      const clock = timers();
      const client = httpClient({
        base: '/',
        key: undefined,
        organization: true,
        ...clock,
        fetch: async () =>
          new Promise((r) => {
            resolveFetch.push(r);
          }),
      });
      const follow = client.follow({
        board: (b) => boards.push(b.version),
        patch() {},
        problem() {},
        connection: (s) => states.push(s),
      });
      try {
        follow.reconnect();
        resolveFetch[1]?.(stream([`event: board\ndata: ${JSON.stringify(BOARD)}\n\n`], true));
        await settle();
        resolveFetch[0]?.(json(status, {}));
        await settle();
        expect(boards).toEqual(['v1']);
        expect(redirect).not.toHaveBeenCalled();
        expect(states.at(-1)).toBe('live');
        follow.reconnect();
        resolveFetch[2]?.(json(status, {}));
        await settle();
        expect(states.at(-1)).toBe('locked');
        expect(redirect).toHaveBeenCalledExactlyOnceWith('/#/workspaces');
        expect(clock.queue).toHaveLength(0);
      } finally {
        follow.close();
        vi.unstubAllGlobals();
      }
    },
  );

  it('tries again with growing waits, and starts over from a whole board', async () => {
    const clock = timers();
    let calls = 0;
    const states: Connection[] = [];
    const client = httpClient({
      base: '/',
      key: undefined,
      backoff: [10, 20, 40],
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      fetch: async () => {
        calls++;
        if (calls < 4) throw new TypeError('refused');
        return stream([`event: board\ndata: ${JSON.stringify(BOARD)}\n\n`]);
      },
    });
    let boards = 0;
    client.follow({
      board: () => boards++,
      patch() {},
      problem() {},
      connection: (state) => states.push(state),
    });
    await settle();
    expect(clock.next()).toBe(10);
    await settle();
    expect(clock.next()).toBe(20);
    await settle();
    expect(clock.next()).toBe(40);
    await settle();
    expect(boards).toBe(1);
    // The stream ended after the board, so it tries again, from the shortest wait.
    expect(clock.queue[0]?.ms).toBe(10);
    expect(states).toEqual(['connecting', 'offline', 'offline', 'offline', 'live', 'offline']);
  });

  it('connects again at once, and stays live, when the server ends a stream on purpose', async () => {
    const clock = timers();
    let calls = 0;
    const states: Connection[] = [];
    const client = httpClient({
      base: '/',
      key: undefined,
      backoff: [10, 20, 40],
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      fetch: async () => {
        calls++;
        return stream([
          `event: board\ndata: ${JSON.stringify(BOARD)}\n\n`,
          'event: again\ndata: {}\n\n',
        ]);
      },
    });
    let boards = 0;
    client.follow({
      board: () => boards++,
      patch() {},
      problem() {},
      connection: (state) => states.push(state),
    });
    await settle();
    expect(clock.next()).toBe(0);
    await settle();
    expect(clock.next()).toBe(0);
    await settle();
    expect(calls).toBe(3);
    expect(boards).toBe(3);
    expect(states).not.toContain('offline');
  });

  it('stops trying when the key is not this server’s', async () => {
    const clock = timers();
    const states: Connection[] = [];
    const client = httpClient({
      base: '/',
      key: 'wrong-key-wrong-key',
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      fetch: async () => json(403, { ok: false, error: { code: 'WRONG_KEY' } }),
    });
    client.follow({
      board() {},
      patch() {},
      problem() {},
      connection: (state) => states.push(state),
    });
    await settle();
    expect(states).toEqual(['connecting', 'locked']);
    expect(clock.queue).toEqual([]);
  });

  it('tries again on a server error, and reconnects or closes when asked', async () => {
    const clock = timers();
    let calls = 0;
    const client = httpClient({
      base: '/',
      key: undefined,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      fetch: async (_url, init) => {
        calls++;
        if (calls === 1) return json(500, {});
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      },
    });
    const states: Connection[] = [];
    const following = client.follow({
      board() {},
      patch() {},
      problem() {},
      connection: (state) => states.push(state),
    });
    await settle();
    expect(states).toEqual(['connecting', 'offline']);
    expect(clock.queue.length).toBe(1);
    following.reconnect();
    expect(clock.queue.length).toBe(0);
    await settle();
    expect(calls).toBe(2);
    following.close();
    await settle();
    following.reconnect();
    await settle();
    expect(calls).toBe(2);
    expect(clock.queue.length).toBe(0);
  });
});

describe('httpClient.attachment', () => {
  it('fetches an attachment once with the key in its header, and gives a blob: address', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const client = httpClient({
      base: 'http://127.0.0.1:7777/',
      key: 'k'.repeat(43),
      fetch: async (url, init) => {
        seen.push({ url: String(url), init: init ?? {} });
        return new Response(new Uint8Array([0x89, 0x50]), {
          headers: { 'Content-Type': 'image/png' },
        });
      },
    });
    const first = await client.attachment?.('attachments/GEN-12/shot.png');
    const again = await client.attachment?.('attachments/GEN-12/shot.png');
    expect(first).toMatch(/^blob:/);
    expect(again).toBe(first);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('http://127.0.0.1:7777/api/attachments/GEN-12/shot.png');
    expect(new Headers(seen[0]?.init.headers).get(KEY_HEADER)).toBe('k'.repeat(43));
    expect(seen[0]?.url).not.toContain('k'.repeat(43));
    URL.revokeObjectURL(first as string);
  });

  it('turns a refusal into an error, and asks again the next time', async () => {
    let calls = 0;
    const client = httpClient({
      base: '/',
      key: undefined,
      fetch: async () => {
        calls += 1;
        return json(404, {
          ok: false,
          error: { code: 'NOT_FOUND', message: 'There is no attachment.', hint: 'Attach it.' },
        });
      },
    });
    const error = await client.attachment?.('attachments/GEN-1/a.png').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await client.attachment?.('attachments/GEN-1/a.png').catch(() => undefined);
    expect(calls).toBe(2);
  });
});
