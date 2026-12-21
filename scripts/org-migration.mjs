// Offline source-checkout migration. Reuses Clara's native TypeScript parsers via its
// existing, locked development dependency. There are no provider requests or remote writes.
import { parseArgs } from 'node:util';
import { register } from 'tsx/esm/api';

const usage = `Usage (from source root, after npm ci):
  node scripts/org-migration.mjs --input <export> --owner-github-id <verified numeric ID> --owner-login <verified login> --dry-run
  node scripts/org-migration.mjs --input <export> --owner-github-id <verified numeric ID> --owner-login <verified login> --output <new-directory>
  node scripts/org-migration.mjs --input <original-export> --output <migrated-copy> --owner-github-id <verified numeric ID> --owner-login <verified login> --validate

Optional: --owner-legacy-actor <explicitly reviewed legacy actor> --name <organization name>
          --timezone <IANA timezone> --dry-run with --output (never writes)
An output must not exist (except in --validate). A migrated v3 input is rejected.
Use only a frozen, sanitized offline v1.2 data export, not the application source.
`;

const unregister = register();
try {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      output: { type: 'string' },
      'owner-github-id': { type: 'string' },
      'owner-login': { type: 'string' },
      'owner-legacy-actor': { type: 'string' },
      'dry-run': { type: 'boolean' },
      validate: { type: 'boolean' },
      name: { type: 'string' },
      timezone: { type: 'string' },
      help: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) console.log(usage);
  else {
    if (!values.input || !values['owner-github-id'] || !values['owner-login'])
      throw Error(`An input and verified owner identity are required.\n${usage}`);
    if (values.validate && (values['dry-run'] || !values.output))
      throw Error(
        '--validate requires an existing --output and cannot be combined with --dry-run.',
      );
    if (!values.validate && !values['dry-run'] && !values.output)
      throw Error('Choose --dry-run or --output.');
    const { migrateOrganization } = await import('./org-migration.ts');
    const report = await migrateOrganization({
      input: values.input,
      output: values.output,
      ownerGithubId: values['owner-github-id'],
      ownerLogin: values['owner-login'],
      ownerLegacyActor: values['owner-legacy-actor'],
      name: values.name ?? 'Clara Organization',
      timezone: values.timezone ?? 'America/New_York',
      mode: values.validate ? 'validate' : values['dry-run'] ? 'dry-run' : 'copy',
    });
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  // Intentional CLI output only; never print board contents, OAuth secrets or private notes.
  console.error(error instanceof Error ? error.message : 'Migration failed.');
  process.exitCode = 1;
} finally {
  unregister();
}
