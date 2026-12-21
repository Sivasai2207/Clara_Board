/** Synthetic benchmark: actual bundled hosted handler and in-memory fake GitHub. No network. */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error Built handler.
import { hostedHandler } from '../dist/hosted.js';
import { systemEnv } from '../library/env.js';
import { serializeTicket } from '../library/format/ticket.js';
import { makeEvent } from '../library/log/log.js';
import { execute } from '../library/ops/engine.js';
import { projectInit } from '../library/ops/project.js';
import { ticketCreate } from '../library/ops/tickets.js';
import { actorId, type OrgManifest } from '../library/organization/types.js';
import { memoryStorage } from '../library/storage/memory.js';
import type { Catalog } from '../library/storage/workspace.js';
import { fakeOrganizationGitHub } from '../test/helpers/fake-organization-github.js';

const origin = 'https://clara.example.invalid';
const f = fakeOrganizationGitHub(origin);
const env = systemEnv(),
  m: OrgManifest = f.manifest,
  cat: Catalog = { version: 1, projects: [], requests: [] },
  files: Record<string, string> = {};
const now = '2026-10-01T12:00:00.000Z';
for (let i = m.users.length; i < 20; i++)
  m.users.push({
    id: crypto.randomUUID(),
    githubId: String(200 + i),
    login: 'fixture-' + i,
    name: 'Fixture user ' + i,
    role: 'USER',
    status: 'ACTIVE',
    createdAt: now,
    authVersion: 0,
  });
let minutes = 0;
for (let w = 0; w < 5; w++) {
  const wid = crypto.randomUUID();
  m.workspaces.push({
    id: wid,
    slug: 'workspace-' + w,
    name: 'Workspace ' + w,
    description: 'Benchmark only',
    archived: false,
    createdAt: now,
    createdBy: m.ownerId,
  });
  for (let p = 0; p < 4; p++) {
    const pid = crypto.randomUUID(),
      key = 'P' + w + p,
      slug = 'benchmark-' + w + '-' + p,
      prefix = 'projects/' + slug + '/.clara/';
    cat.projects.push({
      id: pid,
      key,
      slug,
      name: 'Project ' + w + '-' + p,
      archived: false,
      createdAt: now,
      revision: 1,
    });
    m.projectWorkspaces[pid] = wid;
    for (const person of m.users)
      if (person.role === 'USER')
        m.grants.push({
          scope: 'project',
          scopeId: pid,
          userId: person.id,
          role: 'MEMBER',
          createdAt: now,
          grantedBy: m.ownerId,
        });
    const storage = memoryStorage(),
      person = m.users[0];
    if (!person) throw Error('owner missing');
    const owner = actorId(person);
    await execute(projectInit, { storage, env }, owner, {
      name: 'Project ' + w + '-' + p,
      key,
      people: [owner],
    });
    const first = (
      await execute(ticketCreate, { storage, env }, owner, {
        title: 'Fixture item',
        estimate_minutes: 60,
      })
    ).value.ticket;
    for (const [path, content] of Object.entries(storage.snapshot()))
      if (!path.startsWith('tickets/') && !path.startsWith('activity/'))
        files[prefix + path] = content;
    const events = [];
    for (let i = 1; i <= 50; i++) {
      const ticket = {
        ...first,
        id: key + '-' + i,
        title: 'Benchmark item ' + i,
        created: now,
        updated: now,
      };
      files[prefix + 'tickets/' + ticket.id + '.md'] = serializeTicket(ticket);
      events.push(
        makeEvent(env, owner, 'created', {
          ticket: ticket.id,
          data: { title: ticket.title, type: 'task', status: 'todo', priority: 'p2' },
          ts: now,
        }),
      );
      for (let j = 0; j < 5; j++) {
        const person = m.users[(i + j) % 20];
        if (!person) throw Error('fixture person missing');
        const actor = actorId(person);
        const request_id = 'fixture-' + w + '-' + p + '-' + i + '-' + j,
          date = '2026-10-' + String(((i + j) % 28) + 1).padStart(2, '0');
        const duration = 30 + j * 15;
        minutes += duration;
        const log = {
          id: actor + ':' + request_id,
          revision: '',
          ticket: ticket.id,
          actor,
          date,
          minutes: duration,
          note: '',
          source: 'manual',
          timezone: 'America/New_York',
          team_id: null,
        };
        events.push(
          makeEvent(env, actor, 'worklog_added', {
            ticket: ticket.id,
            data: { log, request_id },
            ts: now,
          }),
        );
      }
    }
    files[prefix + 'activity/2026-10.jsonl'] =
      events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  }
}
files['organization/manifest.json'] = JSON.stringify(m);
files['workspace.json'] = JSON.stringify(cat);
if (process.env.FIXTURE_OUTPUT)
  writeFileSync(resolve(process.env.FIXTURE_OUTPUT), JSON.stringify(files, null, 2) + '\n');
f.github.push(f.repo, files, 'synthetic benchmark');
const make = () => hostedHandler(f.env, { fetch: f.fetcher });
let h = make();
const sign = await h(new Request(origin + '/api/auth/login'));
const state = new URL(sign.headers.get('location') ?? '').searchParams.get('state');
f.github.oauth.codes.set('bench-owner', f.humans.get('owner')?.token ?? '');
const cb = await h(
  new Request(origin + '/api/auth/callback?code=bench-owner&state=' + state, {
    headers: { cookie: (sign.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
  }),
);
if (cb.status !== 302) throw Error('Sign-in failed: ' + cb.status);
const cookie =
  cb.headers
    .getSetCookie()
    .find((x) => x.startsWith('__Host-clara-org='))
    ?.split(';')[0] ?? '';
const call = async (path: string, body?: object, slug?: string) => {
  const t = performance.now(),
    count = f.github.counted(),
    total = f.github.requests.length;
  const res = await h(
    new Request(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        cookie,
        origin,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(slug ? { 'x-clara-project': slug } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
  const result = await res.json();
  return {
    ms: Math.round(performance.now() - t),
    status: res.status,
    quota: f.github.counted() - count,
    requests: f.github.requests.length - total,
    body: result,
  };
};
const metrics: Record<string, unknown> = {
  fixture: { users: 20, workspaces: 5, projects: 20, tickets: 1000, worklogs: 5000, minutes },
  note: 'Local fake GitHub; quota counts exclude simulated installation exchange/metadata; no real network latency, API quotas, Vercel or ARM claims. Parallel per-call counts overlap and are not additive.',
};
for (const [name, path, body, slug] of [
  ['chooser', '/api/workspaces', undefined, undefined],
  ['board', '/api/ops/board.get', {}, cat.projects[0]?.slug],
  ['report', '/api/organization/effort?start=2026-10-01&end=2026-10-31', undefined, undefined],
  ['mutation', '/api/ops/ticket.create', { title: 'Benchmark mutation' }, cat.projects[0]?.slug],
] as const) {
  const arr = [];
  h = make();
  for (let i = 0; i < 6; i++) {
    const r = await call(path, body, slug);
    if (r.status !== 200) throw Error(name + ' failed ' + JSON.stringify(r.body).slice(0, 300));
    if (
      name === 'report' &&
      (r.body.value.totalMinutes !== minutes || r.body.value.distinctItems !== 1000)
    )
      throw Error('Report checksum failed');
    arr.push({ ms: r.ms, quota: r.quota, requests: r.requests });
  }
  const sorted = arr
    .slice(1)
    .map((x) => x.ms)
    .sort((a, b) => a - b);
  metrics[name] = { cold: arr[0], warm: arr.slice(1), p50: sorted[2], p95: sorted[4] };
}
const parallel = await Promise.all(
  Array.from({ length: 5 }, (_, i) =>
    call('/api/ops/ticket.create', { title: 'Concurrent ' + i }, cat.projects[i]?.slug),
  ),
);
metrics.parallel = parallel.map(({ ms, status, quota, requests }) => ({
  ms,
  status,
  quota,
  requests,
}));
const recovered: { index: number; status: number }[] = [];
for (let i = 0; i < parallel.length; i++) {
  const r = parallel[i];
  if (r?.status === 409) {
    const retry = await call(
      '/api/ops/ticket.create',
      { title: 'Concurrent ' + i },
      cat.projects[i]?.slug,
    );
    recovered.push({ index: i, status: retry.status });
    if (retry.status !== 200) throw Error('Conflict retry failed');
  } else if (r?.status !== 200) throw Error('Concurrent mutation failed');
  const board = await call('/api/ops/board.get', {}, cat.projects[i]?.slug);
  if (
    board.status !== 200 ||
    board.body.value.tickets.filter((t: { title: string }) => t.title === 'Concurrent ' + i)
      .length !== 1
  )
    throw Error('Write was lost or duplicated');
}
metrics.conflictRetries = recovered;
metrics.concurrentPersistedExactlyOnce = 5;
metrics.rssMiB = Math.round(process.memoryUsage().rss / 1024 / 1024);
writeFileSync(
  resolve(process.env.BENCH_OUTPUT ?? '../proof/organization-benchmark.json'),
  JSON.stringify(metrics, null, 2) + '\n',
);
console.log(JSON.stringify(metrics, null, 2));
