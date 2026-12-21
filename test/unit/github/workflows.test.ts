/**
 * The workflows Clara writes, its composite action and its own workflows, read as GitHub reads
 * them (D12, D15, E2): every action pinned to a commit, every job with a timeout and only the
 * permissions it needs, a concurrency group, no checkout that keeps the token, and no expression
 * written into a script, where an input or a title could become shell.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  DEFAULT_WORKFLOWS,
  WORKFLOWS,
  workflowFile,
  workflowText,
} from '../../../cli/github/setup.js';
import { PACKAGE_NAME, VERSION } from '../../../library/version.js';

const root = resolve(import.meta.dirname, '../../..');

/** A workflow expression, as written in YAML: `expression('github.token')`. */
const expression = (inside: string): string => `$\{{ ${inside} }}`;

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  if?: string;
}
interface Job {
  'timeout-minutes'?: number;
  needs?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
  if?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': unknown };
  jobs: Record<string, Job>;
}

/** Every `uses:` line, as written, with the comment that names its version. */
function usesLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(- )?uses:/.test(line));
}

function expectPinned(text: string): void {
  const lines = usesLines(text);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  }
}

/** Expressions in scripts: the one way an input or event text becomes shell. */
function expressionsInScripts(steps: Step[]): string[] {
  return steps.flatMap((step) => (step.run?.includes('${{') ? [step.run] : []));
}

const templates = WORKFLOWS.map((name) => {
  const raw = readFileSync(join(root, 'templates', 'workflows', workflowFile(name)), 'utf8');
  const text = workflowText(raw, 'main');
  return { name, raw, text, workflow: parse(text) as Workflow };
});

describe('the workflows clara github setup writes', () => {
  it('are one template for each mode, and the default is validate and sync', () => {
    expect(readdirSync(join(root, 'templates', 'workflows')).sort()).toEqual(
      WORKFLOWS.map(workflowFile).sort(),
    );
    expect(DEFAULT_WORKFLOWS).toEqual(['validate', 'sync']);
  });

  for (const { name, raw, text, workflow } of templates) {
    describe(workflowFile(name), () => {
      it('runs its own mode of this version of Clara', () => {
        expect(raw).toContain('__CLARA_VERSION__');
        expect(text).not.toMatch(/__[A-Z_]+__/);
        const runs = Object.values(workflow.jobs)
          .flatMap((job) => job.steps ?? [])
          .flatMap((step) => (step.run?.includes('npx') ? [step.run] : []));
        // One run of Clara, but for work, whose agents and push are two jobs (D-137).
        expect(runs).toHaveLength(name === 'work' ? 2 : 1);
        for (const each of runs) {
          expect(each).toMatch(
            new RegExp(
              `^npx --yes ${PACKAGE_NAME}@${VERSION.replaceAll('.', '\\.')} github action ${name}\\b`,
            ),
          );
        }
      });

      it('pins every action to a commit', () => {
        expectPinned(text);
      });

      it('grants nothing by default, and each job only what it needs, with a timeout', () => {
        expect(workflow.permissions).toEqual({});
        for (const job of Object.values(workflow.jobs)) {
          expect(job['timeout-minutes']).toBeGreaterThan(0);
          expect(job['timeout-minutes']).toBeLessThanOrEqual(60);
          expect(job.permissions).toBeDefined();
          for (const level of Object.values(job.permissions ?? {})) {
            expect(['read', 'write']).toContain(level);
          }
        }
      });

      it('has a concurrency group, so two runs never race', () => {
        expect(workflow.concurrency?.group).toMatch(/^clara-/);
      });

      it('writes no expression into a script', () => {
        for (const job of Object.values(workflow.jobs)) {
          expect(expressionsInScripts(job.steps ?? [])).toEqual([]);
        }
      });

      it('checks out without keeping the token', () => {
        const checkouts = Object.values(workflow.jobs)
          .flatMap((job) => job.steps ?? [])
          .filter((step) => step.uses?.startsWith('actions/checkout@'));
        for (const step of checkouts) expect(step.with?.['persist-credentials']).toBe(false);
      });

      it('never runs a pull request from a fork with secrets or write access', () => {
        expect(Object.keys(workflow.on)).not.toContain('pull_request_target');
      });
    });
  }

  it('only writes to the repository from the modes that commit or comment', () => {
    const writes = templates.flatMap(({ name, workflow }) =>
      Object.values(workflow.jobs).flatMap((job) =>
        Object.entries(job.permissions ?? {})
          .filter(([, level]) => level === 'write')
          .map(([scope]) => `${name}:${scope}`),
      ),
    );
    expect(writes.sort()).toEqual(
      [
        'publish:id-token',
        'publish:pages',
        // Routines commit the tickets they make to the base branch, as sync commits the board.
        'routines:contents',
        'sync:contents',
        'validate:pull-requests',
        'work:contents',
        'work:pull-requests',
      ].sort(),
    );
  });

  it('pass the secrets only to the steps that use them', () => {
    for (const { workflow } of templates) {
      for (const job of Object.values(workflow.jobs)) {
        for (const step of job.steps ?? []) {
          const secrets = Object.values(step.env ?? {}).filter(
            (value) => typeof value === 'string' && value.includes('secrets.'),
          );
          if (secrets.length > 0) expect(step.run).toBeDefined();
          expect(JSON.stringify(step.with ?? {})).not.toContain('secrets.');
        }
      }
    }
  });

  it('skip cleanly without the secret: work looks for a key before anything runs', () => {
    const work = templates.find(({ name }) => name === 'work')?.workflow as Workflow;
    const [look, ...rest] = work.jobs.work?.steps ?? [];
    expect(look?.run).toContain('::notice::Nothing was worked');
    for (const step of rest)
      expect(step.if).toMatch(/^steps\.keys\.outputs\.found == 'true'( &&|$)/);
  });

  it('run the agents where no token can write, and push from a job that runs none (D-137)', () => {
    const work = templates.find(({ name }) => name === 'work')?.workflow as Workflow;
    const agents = work.jobs.work as Job;
    const land = work.jobs.land as Job & { needs?: string };
    expect(agents.permissions).toEqual({ contents: 'read' });
    const agentSteps = agents.steps ?? [];
    for (const step of agentSteps) {
      expect(Object.keys(step.env ?? {})).not.toContain('GITHUB_TOKEN');
      expect(Object.keys(step.env ?? {})).not.toContain('GH_TOKEN');
      expect(JSON.stringify(step.with ?? {})).not.toContain('token');
    }
    const run = agentSteps.find((step) => step.run?.includes('github action work'));
    expect(run?.run).toContain('--out "$RUNNER_TEMP/clara-work"');
    const upload = agentSteps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with?.path).toBe(`${expression('runner.temp')}/clara-work`);

    expect(land.needs).toBe('work');
    expect(land.if).toBe("needs.work.outputs.land == 'true'");
    expect(land.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
    const landSteps = land.steps ?? [];
    // No agent is installed or keyed here, and no secret reaches it.
    expect(JSON.stringify(landSteps)).not.toMatch(/secrets\.|npm install|claude-code|codex/);
    const download = landSteps.find((step) => step.uses?.startsWith('actions/download-artifact@'));
    expect(download?.with).toEqual({
      name: 'clara-work',
      path: `${expression('runner.temp')}/clara-work`,
    });
    const push = landSteps.find((step) => step.run?.includes('github action work'));
    expect(push?.run).toMatch(/ --land "\$RUNNER_TEMP\/clara-work"$/);
    expect(push?.env).toEqual({ GITHUB_TOKEN: expression('github.token') });
  });

  it('publish after a sync only when the sync passed, on a push or by hand', () => {
    const publish = templates.find(({ name }) => name === 'publish')?.workflow as Workflow;
    expect(publish.on.workflow_run).toEqual({ workflows: ['Clara sync'], types: ['completed'] });
    const when = publish.jobs.build?.if?.replace(/\s+/g, ' ').trim();
    expect(when).toBe(
      "github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion == 'success' && (github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch'))",
    );
    // Deploying needs the build, so nothing runs past a refused one.
    expect((publish.jobs.deploy as Job & { needs?: string }).needs).toBe('build');
  });

  it('quote the base branch, whatever its name', () => {
    const text = workflowText(templates[0]?.raw as string, 'release/2026.11');
    const workflow = parse(text) as Workflow;
    expect(workflow.on.pull_request).toEqual({ branches: ['release/2026.11'] });
  });
});

describe("Clara's composite action", () => {
  const text = readFileSync(join(root, 'action', 'action.yml'), 'utf8');
  const action = parse(text) as {
    inputs: Record<string, { required?: boolean; default?: string }>;
    runs: { using: string; steps: (Step & { shell?: string })[] };
  };

  it('is composite, pins its one action, and takes the mode it runs', () => {
    expect(action.runs.using).toBe('composite');
    expectPinned(text);
    expect(action.inputs.mode?.required).toBe(true);
  });

  it('runs the package by the name package.json gives it', () => {
    const named = [...text.matchAll(/npx --yes "([\w@/.-]+)@\$VERSION"/g)].map((m) => m[1]);
    expect(named).toEqual([PACKAGE_NAME]);
  });

  it('passes every input to its script through the environment', () => {
    expect(expressionsInScripts(action.runs.steps)).toEqual([]);
    const script = action.runs.steps.find((step) => step.run !== undefined);
    expect(script?.shell).toBe('bash');
    for (const input of Object.keys(action.inputs)) {
      if (input === 'node-version') continue;
      expect(JSON.stringify(script?.env)).toContain(`inputs.${input} }}`);
    }
  });
});

describe("Clara's own workflows", () => {
  const folder = join(root, '.github', 'workflows');
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.yml'))) {
    it(`${file} pins its actions and gives each job a timeout and its permissions`, () => {
      const text = readFileSync(join(folder, file), 'utf8');
      const workflow = parse(text) as Workflow;
      for (const line of usesLines(text)) {
        if (line.includes('uses: ./')) continue;
        expect(line).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
      }
      expect(workflow.permissions).toBeDefined();
      for (const job of Object.values(workflow.jobs)) {
        expect(job['timeout-minutes']).toBeGreaterThan(0);
      }
      // pull_request_target runs with the base branch's token and secrets, so a workflow on it
      // must never check out, let alone run, the pull request's code.
      if (Object.keys(workflow.on).includes('pull_request_target')) {
        const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
        expect(steps.filter((step) => step.uses?.startsWith('actions/checkout@'))).toEqual([]);
        expect(steps.filter((step) => step.run !== undefined)).toEqual([]);
      }
    });
  }
});

describe('Inert upstream release examples (SPEC E2)', () => {
  interface ReleaseJob extends Omit<Job, 'needs'> {
    needs?: string | string[];
    environment?: string;
    outputs?: Record<string, string>;
  }
  interface ReleaseWorkflow extends Omit<Workflow, 'jobs'> {
    jobs: Record<string, ReleaseJob>;
  }
  const folder = join(root, 'docs', 'upstream-workflow-examples');
  const read = (file: string) =>
    parse(readFileSync(join(folder, file + '.txt'), 'utf8')) as ReleaseWorkflow;
  const release = read('release.yml');
  const canary = read('canary.yml');
  const when = (job: ReleaseJob | undefined) => job?.if?.replace(/\s+/g, ' ').trim();
  const steps = (job: ReleaseJob | undefined) => job?.steps ?? [];
  /** The scripts of a job, in order, as one text. */
  const scripts = (job: ReleaseJob | undefined) =>
    steps(job)
      .flatMap((step) => (step.run === undefined ? [] : [step.run]))
      .join('\n');

  it('grant nothing by default, never cancel a release, and give every job a timeout', () => {
    for (const workflow of [release, canary]) {
      expect(workflow.permissions).toEqual({});
      for (const job of Object.values(workflow.jobs)) {
        expect(job['timeout-minutes']).toBeGreaterThan(0);
        expect(job['timeout-minutes']).toBeLessThanOrEqual(60);
        expect(job.permissions).toBeDefined();
      }
    }
    expect(release.concurrency).toEqual({ group: 'release', 'cancel-in-progress': false });
    expect(canary.concurrency?.group).toBe('canary');
  });

  it('run on pushes to main, and the release also by hand', () => {
    expect(release.on).toEqual({
      push: { branches: ['main'] },
      workflow_dispatch: expect.anything(),
    });
    const inputs = (release.on.workflow_dispatch as { inputs: Record<string, unknown> }).inputs;
    expect(inputs.version).toMatchObject({ required: true, type: 'string' });
    // A run by hand rehearses unless a person says otherwise (D-067).
    expect(inputs.dry_run).toMatchObject({ type: 'boolean', default: true });
    expect(canary.on).toEqual({ push: { branches: ['main'] } });
  });

  it('keep the release pull request only once the switch is set, with a job that runs no code', () => {
    const job = release.jobs['release-please'];
    expect(when(job)).toBe(
      "github.event_name == 'push' && (vars.CLARA_PUBLISH == 'true' || vars.CLARA_PUBLISH == 'false')",
    );
    expect(job?.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
    // The token can write, so nothing from the repository is checked out or run beside it.
    expect(steps(job)).toHaveLength(1);
    const [step] = steps(job);
    expect(step?.uses).toMatch(/^googleapis\/release-please-action@[0-9a-f]{40}$/);
    expect(step?.run).toBeUndefined();
    expect(step?.with).toEqual({
      'config-file': 'release-please-config.json',
      'manifest-file': '.release-please-manifest.json',
      // With the switch off, a merged release pull request makes no tag and no release.
      'skip-github-release': expression("vars.CLARA_PUBLISH != 'true'"),
    });
  });

  it('publish only by hand or after release-please created a release with the switch on', () => {
    const job = release.jobs.publish;
    expect(job?.needs).toBe('release-please');
    expect(when(job)).toBe(
      "!cancelled() && (github.event_name == 'workflow_dispatch' || (needs.release-please.result == 'success' && needs.release-please.outputs.release_created == 'true' && vars.CLARA_PUBLISH == 'true'))",
    );
    expect(job?.environment).toBe('npm');
    expect(job?.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    const checkout = steps(job).find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.ref).toBe(expression('needs.release-please.outputs.sha || github.sha'));
    const check = steps(job).find((step) => step.run?.includes("require('./package.json')"));
    expect(check?.env?.WANTED).toBe(
      expression('inputs.version || needs.release-please.outputs.version'),
    );
    const publish = steps(job).find((step) => step.run?.includes('npm publish'));
    // Only a run by hand can be a dry run; a merged release pull request publishes.
    expect(publish?.env?.DRY_RUN).toBe(
      expression("github.event_name == 'workflow_dispatch' && inputs.dry_run"),
    );
  });

  it('run every gate, with the browser the journeys need, before anything is published', () => {
    for (const job of [release.jobs.publish, canary.jobs.publish]) {
      const text = scripts(job);
      const browser = text.indexOf('node scripts/e2e.mjs --install --with-deps');
      const gates = text.indexOf('node scripts/ci.mjs');
      expect(browser).toBeGreaterThan(-1);
      expect(gates).toBeGreaterThan(browser);
      expect(text.indexOf('npm publish')).toBeGreaterThan(gates);
      expect(text).not.toMatch(/scripts\/ci\.mjs --(skip|only)/);
    }
  });

  it('move the major tag only after the version is on npm, and only with the switch on', () => {
    const job = release.jobs['action-tag'];
    expect(job?.needs).toEqual(['release-please', 'publish']);
    expect(when(job)).toBe(
      "needs.release-please.outputs.release_created == 'true' && vars.CLARA_PUBLISH == 'true'",
    );
    expect(job?.permissions).toEqual({ contents: 'write' });
    // It moves one ref through the API: no checkout, so no code runs beside the token.
    expect(steps(job).filter((step) => step.uses !== undefined)).toEqual([]);
    const text = scripts(job);
    expect(text).toContain('tag="v$MAJOR"');
    expect(text).toMatch(/git\/refs\/tags\/\$tag" -f sha="\$SHA" -F force=true/);
    expect(release.jobs['release-please']?.outputs).toMatchObject({
      release_created: expression('steps.release.outputs.release_created'),
      version: expression('steps.release.outputs.version'),
      major: expression('steps.release.outputs.major'),
      sha: expression('steps.release.outputs.sha'),
    });
  });

  it('publish a next build behind the same switch, from a version it never commits', () => {
    const job = canary.jobs.publish;
    expect(when(job)).toBe("vars.CLARA_PUBLISH == 'true'");
    expect(job?.environment).toBe('npm-next');
    expect(job?.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    const text = scripts(job);
    expect(text).toContain('-next.$short');
    expect(text).toContain('npm version "$version" --no-git-tag-version --ignore-scripts');
    // The plugin carries the version too, so it is written again before the docs gate.
    expect(text.indexOf('npm run -s docs')).toBeGreaterThan(text.indexOf('npm version'));
    expect(text.indexOf('node scripts/ci.mjs')).toBeGreaterThan(text.indexOf('npm run -s docs'));
    const publishes = text.split('\n').filter((line) => /\bnpm publish\b/.test(line));
    expect(publishes).toEqual(['npm publish --provenance --access public --tag next']);
    expect(text).not.toMatch(/\bgit (commit|push|tag)\b/);
  });

  it('only ever let the publish jobs prove their identity to npm', () => {
    const minted = [release, canary].flatMap((workflow) =>
      Object.entries(workflow.jobs)
        .filter(([, job]) => job.permissions?.['id-token'] === 'write')
        .map(([name, job]) => `${name}:${job.environment}`),
    );
    expect(minted).toEqual(['publish:npm', 'publish:npm-next']);
  });
});

describe("release-please's settings", () => {
  const json = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const manifest = json('package.json') as { name: string; version: string };
  const config = json('release-please-config.json') as {
    'release-type': string;
    'include-component-in-tag': boolean;
    'bump-minor-pre-major': boolean;
    packages: Record<string, Record<string, unknown>>;
  };

  it('release the one package at the root, by the name and version package.json gives', () => {
    expect(config['release-type']).toBe('node');
    expect(Object.keys(config.packages)).toEqual(['.']);
    expect(config.packages['.']?.['package-name']).toBe(PACKAGE_NAME);
    expect(manifest.name).toBe(PACKAGE_NAME);
    expect(json('.release-please-manifest.json')).toEqual({ '.': manifest.version });
    // Tags are v1.2.3, the form the Action's major tag and the launch checklist use.
    expect(config['include-component-in-tag']).toBe(false);
    // Below 1.0.0 a breaking change raises the minor version: 1.0.0 is a person's call.
    expect(config['bump-minor-pre-major']).toBe(true);
  });

  it('raise the plugin with the package, so the generated docs stay current', () => {
    expect(config.packages['.']?.['extra-files']).toEqual([
      { type: 'json', path: 'plugin/.claude-plugin/plugin.json', jsonpath: '$.version' },
    ]);
    expect(json('plugin/.claude-plugin/plugin.json').version).toBe(manifest.version);
  });

  it('write CHANGELOG.md, whose title and introduction stay above every release', () => {
    expect(config.packages['.']?.['changelog-path']).toBe('CHANGELOG.md');
    // release-please writes above the first heading that starts with a version. With none,
    // it puts a title of its own on top and turns the file's into a section: a release pull
    // request that did that fails here.
    const lines = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split('\n');
    expect(lines[0]).toBe('# Changelog');
    expect(lines.filter((line) => /^#{1,2} /.test(line) && /changelog/i.test(line))).toEqual([
      '# Changelog',
    ]);
    const firstSection = lines.findIndex((line) => line.startsWith('## '));
    expect(lines.slice(1, firstSection).join('\n')).toMatch(/release-please/);
  });
});

describe("pages.yml, Clara's website", () => {
  const text = readFileSync(
    join(root, 'docs', 'upstream-workflow-examples', 'pages.yml.txt'),
    'utf8',
  );
  const workflow = parse(text) as Workflow;
  const build = workflow.jobs.build;
  const deploy = workflow.jobs.deploy;
  const steps = build?.steps ?? [];
  const at = (find: (step: Step) => boolean): number => steps.findIndex(find);
  const board = at((step) => step.uses === './action');
  const site = at((step) => step.run?.trim() === 'node scripts/site.mjs _site');
  const upload = at((step) => step.uses?.startsWith('actions/upload-pages-artifact@') === true);

  it('starts by hand only, one run at a time, with no permission it does not name', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency).toEqual({ group: 'pages', 'cancel-in-progress': false });
  });

  it('writes the board into board/ first, from this checkout, then builds the site around it', () => {
    expect(board).toBeGreaterThan(-1);
    expect(steps[board]?.with).toEqual({
      mode: 'publish',
      version: 'workspace',
      out: '_site/board',
    });
    expect(site).toBeGreaterThan(board);
    expect(steps[site]?.if).toBeUndefined();
    expect(upload).toBeGreaterThan(site);
    expect(expressionsInScripts(steps)).toEqual([]);
  });

  it('uploads the whole site, and only when Pages takes it', () => {
    expect(steps[upload]?.with).toEqual({ path: '_site' });
    expect(steps[upload]?.if).toBe(
      `steps.${String((steps[board] as { id?: string }).id)}.outputs.deploy == 'true'`,
    );
    expect(build?.permissions).toEqual({ contents: 'read', pages: 'read' });
    expect(deploy?.needs).toBe('build');
    expect(deploy?.if).toBe("needs.build.outputs.deploy == 'true'");
    expect(deploy?.permissions).toEqual({ pages: 'write', 'id-token': 'write' });
    expect((deploy?.steps ?? []).map((step) => step.uses?.split('@')[0])).toEqual([
      'actions/deploy-pages',
    ]);
  });

  it('builds what it uploads, and the folder is never committed', () => {
    expect(readFileSync(join(root, '.gitignore'), 'utf8').split('\n')).toContain('_site/');
    expect(readdirSync(join(root, 'website')).sort()).toEqual(['assets', 'index.html']);
    expect(readdirSync(join(root, 'website', 'assets')).sort()).toEqual([
      'docs.css',
      'icon.svg',
      'site.css',
      'social.png',
    ]);
  });
});
