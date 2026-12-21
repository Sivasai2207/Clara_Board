// Offline only. Never contacts GitHub or changes source files. No production data is used
// unless the operator explicitly provides an exported backup and an empty output folder.

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const [source, slug, ...args] = process.argv.slice(2);
if (
  !source ||
  !slug ||
  !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
  slug.length > 64 ||
  ['api', 'assets', 'projects', 'workspace', 'auth', 'mcp', 'new', 'admin'].includes(slug)
)
  throw Error(
    'Usage: node scripts/workspace-migration.mjs <backup/.clara> <slug> [--output <new-directory>]',
  );
const base = resolve(source);
const config = JSON.parse(readFileSync(join(base, 'config.json'), 'utf8'));
assert(
  /^[A-Z][A-Z0-9]{1,7}$/.test(config.key) &&
    typeof config.name === 'string' &&
    config.name.length <= 120,
  'Invalid board config',
);
const files = new Map();
function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name),
      path = relative(base, file).split('\\').join('/');
    if (path.split('/').some((s) => ['.local', '.cache', '.git'].includes(s))) continue;
    if (lstatSync(file).isSymbolicLink()) throw Error('Symbolic links are not migrated: ' + path);
    if (entry.isDirectory()) scan(file);
    else if (entry.isFile()) files.set(path, readFileSync(file));
    else throw Error('Unsupported file ' + path);
  }
}
scan(base);
const manifest = [...files]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, data]) => ({
    path,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
const report = {
  mode: args[0] === '--output' ? 'offline-copy' : 'dry-run',
  slug,
  key: config.key,
  files: manifest.length,
  tickets: manifest.filter((e) => /^tickets\/.*\.md$/.test(e.path)).length,
  activityFiles: manifest.filter((e) => /^activity\/.*\.jsonl$/.test(e.path)).length,
  manifest,
};
if (args.length) {
  if (args.length !== 2 || args[0] !== '--output' || !args[1]) throw Error('Invalid output option');
  const out = resolve(args[1]);
  if (existsSync(out) || out.startsWith(base + '/') || base.startsWith(out + '/'))
    throw Error('Output must be a new directory outside backup');
  mkdirSync(out);
  const root = join(out, 'projects', slug, '.clara');
  for (const [path, data] of files) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
    assert(readFileSync(target).equals(data));
  }
  writeFileSync(
    join(out, 'workspace.json'),
    JSON.stringify(
      {
        version: 1,
        projects: [
          {
            id: randomUUID(),
            slug,
            key: config.key,
            name: config.name,
            archived: false,
            createdAt: new Date().toISOString(),
            revision: 1,
          },
        ],
        requests: [],
      },
      null,
      2,
    ) + '\n',
  );
  writeFileSync(join(out, 'migration-manifest.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
