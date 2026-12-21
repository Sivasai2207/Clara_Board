/** Create the known 22-day v1.2 study fixture for offline migration rehearsal. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fixedEnv } from '../library/env.js';
import { execute } from '../library/ops/engine.js';
import { projectInit } from '../library/ops/project.js';
import { ticketCreate } from '../library/ops/tickets.js';
import { timeSettings, worklogAdd } from '../library/ops/time.js';
import { memoryStorage } from '../library/storage/memory.js';
import { projectRoot } from '../library/storage/workspace.js';

const output = resolve(process.argv[2] ?? '../synthetic/v12-export');
if (existsSync(output)) throw Error('Output already exists; choose a new empty destination.');
mkdirSync(output, { recursive: true });
const board = memoryStorage(),
  date = '2026-12-21T12:00:00.000Z',
  env = fixedEnv({ start: date, stepMs: 0 }),
  session = { storage: board, env };
const p = {
  id: crypto.randomUUID(),
  slug: 'ai-engineer-preparation',
  key: 'AIENG',
  name: 'AI Engineer Preparation',
  archived: false,
  createdAt: date,
  revision: 1,
};
const write = (f: string, content: string) => {
  const path = join(output, f);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
await execute(projectInit, session, 'owner', { name: p.name, key: p.key, people: ['owner'] });
await execute(timeSettings, session, 'owner', {
  timezone: 'America/New_York',
  target: null,
  request_id: 'fixture-settings',
});
const days = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 9, i + 1)))
  .filter((d) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6)
  .map((d) => d.toISOString().slice(0, 10));
let seed = 1427,
  minutes = 0;
for (const [i, day] of days.entries()) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const duration = i === 0 ? 405 : 120 + Math.floor((seed / 4294967296) * 25) * 15;
  const t = (
    await execute(ticketCreate, session, 'owner', {
      title: 'Synthetic study task ' + (i + 1),
      estimate_minutes: 360,
    })
  ).value.ticket;
  await execute(worklogAdd, session, 'owner', {
    ticket: t.id,
    date: day,
    minutes: duration,
    request_id: 'fixture-day-' + i,
  });
  minutes += duration;
}
for (const [path, content] of Object.entries(board.snapshot()))
  write(projectRoot(p.slug) + '/' + path, content);
write(
  'workspace.json',
  JSON.stringify({ version: 1, projects: [p], requests: [] }, null, 2) + '\n',
);
if (minutes !== 6975 || days.length !== 22) throw Error('Fixture checksum failed.');
console.log(JSON.stringify({ days: days.length, minutes, synthetic: true }));
