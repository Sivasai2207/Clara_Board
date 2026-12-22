/**
 * Planning as a person types it (D10, D-120): `clara idea --from`, then `clara plan`, where
 * the fake planner (E1) reads the idea through Clara's MCP server and proposes a plan with
 * clara_plan_propose; then `clara plan show`, `plan edit`, and `plan apply` putting it all on
 * the board as one change; then `clara plan --update` proposing what changed since. The M6
 * proof: a plan produced by the fake planner, and applied.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CliSession, cliSession } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

const IDEA = `# Lunchline

A queue for the office canteen: people order from their desk and collect when it is ready.

## Ordering

- Browse today's menu
- Place an order from the desk
- Cancel an order before the kitchen starts it

## Kitchen

- See the orders in the order they came
- Mark an order as ready
`;

interface Logged {
  plan: string | null;
  prompt: string;
  instructions: string;
  env: Record<string, string | null>;
}

interface Planning {
  s: CliSession;
  home: string;
  clara(
    args: string[],
    mode?: string,
    extra?: Parameters<CliSession['clara']>[1],
  ): ReturnType<CliSession['clara']>;
  calls(): Logged[];
  json<T>(args: string[]): Promise<T>;
}

async function planning(idea = IDEA): Promise<Planning> {
  const s = cliSession({ git: true });
  const home = tempDir('clara-plan-');
  const log = join(home, 'fake-agent.jsonl');
  const env = { CLARA_HOME: home, FAKE_AGENT_LOG: log };
  await s.ok(['init', '--yes', '--key', 'LUN'], { env });
  await s.ok(['config', 'routing', JSON.stringify([{ agent: 'claude' }])], { env });
  if (idea !== '') await s.ok(['idea', '--from', '-'], { env, stdin: idea });
  await s.ok(['trust', '--yes'], { env });
  const clara: Planning['clara'] = (args, mode = 'propose', extra = {}) =>
    s.clara(args, { ...extra, env: { ...env, FAKE_PLAN_MODE: mode, ...extra.env } });
  return {
    s,
    home,
    clara,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as Logged)
        : [],
    async json<T>(args: string[]) {
      const result = await clara([...args, '--json']);
      expect(result.code, result.err).toBe(0);
      return JSON.parse(result.out) as T;
    },
  };
}

interface Shown {
  ticket: {
    id: string;
    type: string;
    status: string;
    points?: number;
    epic?: string;
    sprint?: string;
    depends_on?: string[];
    body: string;
  };
}

// Each plan starts the fake planner, with Clara's MCP server from source.
describe('clara idea', () => {
  it('saves a file or standard input as the idea, and prints it', async () => {
    const h = await planning('');
    const empty = await h.clara(['idea']);
    expect(empty.out).toContain('The idea is empty.');
    expect(empty.out).toContain('clara idea --from <file>');

    writeFileSync(join(h.home, 'draft.md'), IDEA);
    const saved = await h.clara(['idea', '--from', join(h.home, 'draft.md')]);
    expect(saved.code, saved.err).toBe(0);
    expect(saved.out).toContain('Saved the idea: 9 lines in .clara/idea.md.');
    expect(h.s.file('idea.md')).toBe(IDEA);
    expect((await h.clara(['idea'])).out).toContain('## Kitchen');

    const again = await h.clara(['idea', '--from', '-'], 'propose', { stdin: IDEA });
    expect(again.out).toContain('The idea is already this text, so nothing changed.');

    const missing = await h.clara(['idea', '--from', 'nowhere.md']);
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain('Could not read nowhere.md.');
  });
});

describe('clara plan', { timeout: 120_000 }, () => {
  it('asks the planner for a plan, read-only, and shows it as a tree to review', async () => {
    const h = await planning();
    await h.s.ok(['add', 'Pick the menu supplier', '--points', '3']);
    const planned = await h.clara(['plan']);
    expect(planned.code, planned.err).toBe(0);
    expect(planned.out).toContain('agent:claude plans from the idea');
    expect(planned.out).toContain('It reads the repository and the board, and can change neither.');
    expect(planned.out).toContain('· clara_plan_propose');
    expect(planned.out).toMatch(/agent:claude proposed a plan\. \d+ s, \$\d+\.\d\d\./);
    expect(planned.out).toMatch(/Plan [0-9A-Z]{26} {2}waiting for review/);
    expect(planned.out).toContain('Epics and stories 5 stories, 10 points');
    expect(planned.out).toContain('  E1  Ordering');
    expect(planned.out).toContain('    S2  Place an order from the desk  2 pts · sprint 1');
    expect(planned.out).toContain('        waits for S1');
    expect(planned.out).toContain('Questions for you');
    expect(planned.out).toContain('clara plan apply  puts it on the board in one commit');
    expect(planned.out).toContain('clara serve  does all of this in the browser, beside the idea');

    // The planner was started for a plan, with the idea and the board in its prompt.
    const [call] = h.calls();
    expect(call?.plan).toBe('propose');
    expect(call?.env.CLARA_PLAN_RUN).toMatch(/^[0-9A-Z]{26}$/);
    expect(call?.prompt).toContain('## Ordering');
    expect(call?.prompt).toContain('LUN-1 · task · todo · 3 pts · Pick the menu supplier');
    expect(call?.instructions).toContain('# This plan');

    // Nothing reached the board: the plan waits on this machine.
    const listed = await h.json<{ count: number }>(['list']);
    expect(listed.count).toBe(1);
    const plans = await h.json<{ plans: { status: string; stories: number }[] }>(['plan', 'list']);
    expect(plans.plans).toEqual([expect.objectContaining({ status: 'review', stories: 5 })]);
  });

  it('applies the reviewed plan as one change: epics, stories, dependencies and sprints', async () => {
    const h = await planning();
    expect((await h.clara(['plan'])).code).toBe(0);

    const edited = await h.clara(['plan', 'edit', 'S3', '--skip']);
    expect(edited.code, edited.err).toBe(0);
    expect(edited.out).toContain('Changed S3 in the plan');
    await h.s.ok(['plan', 'edit', 'S4', '--points', '5', '--priority', 'p1']);
    const shown = await h.clara(['plan', 'show']);
    expect(shown.out).toContain('Cancel an order before the kitchen starts it (left out)');
    expect(shown.out).toContain('S4  See the orders in the order they came  5 pts · p1 · sprint 2');

    const applied = await h.clara(['plan', 'apply']);
    expect(applied.code, applied.err).toBe(0);
    expect(applied.out).toContain(
      'Applied the plan: created 2 epics and 4 stories (LUN-1 to LUN-6); in 2 sprints',
    );

    const story = (await h.json<Shown>(['show', 'LUN-4'])).ticket;
    expect(story).toMatchObject({ type: 'story', status: 'todo', points: 2, epic: 'LUN-1' });
    expect(story.depends_on).toEqual(['LUN-3']);
    expect(story.body).toContain('Place an order from the desk works as the idea describes');
    const kitchen = (await h.json<Shown>(['show', 'LUN-5'])).ticket;
    expect(kitchen).toMatchObject({ points: 5, epic: 'LUN-2' });
    expect(kitchen.sprint).not.toBe(story.sprint);

    // One change on the board, which one undo takes back whole.
    const log = await h.json<{ events: { kind: string }[] }>(['log']);
    expect(log.events.filter((event) => event.kind === 'plan_applied')).toHaveLength(1);
    expect(log.events.filter((event) => event.kind === 'created')).toHaveLength(6);

    const none = await h.clara(['plan', 'apply']);
    expect(none.code).not.toBe(0);
    expect(none.err).toContain('No plan is waiting for review on this machine.');
    const { plans } = await h.json<{ plans: { id: string }[] }>(['plan', 'list']);
    const twice = await h.clara(['plan', 'apply', plans[0]?.id.slice(0, 8) ?? '']);
    expect(twice.code).not.toBe(0);
    expect(twice.err).toContain('applied');

    await h.s.ok(['undo']);
    expect((await h.json<{ count: number }>(['list'])).count).toBe(0);
    // Undone, the plan can be applied again.
    expect((await h.clara(['plan', 'apply'])).code).toBe(0);
    expect((await h.json<{ count: number }>(['list'])).count).toBe(6);
  });

  it('with --update, proposes what to add, size and archive against the board', async () => {
    const h = await planning();
    expect((await h.clara(['plan'])).code).toBe(0);
    await h.s.ok(['plan', 'apply']);
    // The idea moves on: the menu is on paper now, people pay at the desk, and orders get a
    // receipt, which someone already put on the board without a size.
    const next = IDEA.replace("- Browse today's menu\n", '')
      .replace('- Cancel an order', '- Pay for an order with a card\n- Cancel an order')
      .replace('- Mark an order as ready\n', '- Mark an order as ready\n- Print a receipt\n');
    await h.s.ok(['idea', '--from', '-'], { stdin: next });
    await h.s.ok(['add', 'Print a receipt', '--epic', 'LUN-2']);

    const updated = await h.clara(['plan', '--update'], 'update');
    expect(updated.code, updated.err).toBe(0);
    expect(updated.out).toContain('agent:claude compares the idea with the board');
    expect(updated.out).toContain('LUN-1  Ordering  on the board');
    expect(updated.out).toContain('S1  Pay for an order with a card  2 pts · sprint 1');
    expect(updated.out).not.toContain('Sprint 2');
    expect(updated.out).toContain('Changes to tickets on the board (1)');
    expect(updated.out).toContain('LUN-8 Print a receipt  2 points');
    expect(updated.out).toContain('Archived, as the idea no longer needs them (1)');
    expect(updated.out).toContain("LUN-3 Browse today's menu");

    const applied = await h.clara(['plan', 'apply']);
    expect(applied.code, applied.err).toBe(0);
    expect(applied.out).toContain('created 1 story (LUN-9)');
    expect(applied.out).toContain('changed LUN-8');
    expect(applied.out).toContain('archived LUN-3');
    expect((await h.json<Shown>(['show', 'LUN-8'])).ticket.points).toBe(2);
    expect((await h.json<Shown>(['show', 'LUN-9'])).ticket.epic).toBe('LUN-1');
    const archived = await h.clara(['show', 'LUN-3']);
    expect(archived.out).toMatch(/archived/i);
  });

  it('refuses a plan with a cycle, and takes the one the planner fixed', async () => {
    const h = await planning();
    const planned = await h.clara(['plan'], 'bad');
    expect(planned.code, planned.err).toBe(0);
    // It proposed twice: the tangled plan, refused, then the one it fixed.
    expect(planned.out.match(/· clara_plan_propose/g)).toHaveLength(2);
    expect(planned.out).not.toContain('things stop it');
    expect(planned.out).toContain('waits for S1');
    const plans = await h.json<{ plans: unknown[] }>(['plan', 'list']);
    expect(plans.plans).toHaveLength(1);
  });

  it('ends without a plan when the planner proposes none, or tries to change things', async () => {
    const none = await planning();
    const quiet = await none.clara(['plan'], 'none');
    expect(quiet.code).toBe(1);
    expect(quiet.out).toContain('agent:claude proposed no plan.');
    expect(quiet.out).toContain('the idea does not say who it is for');

    const meddler = await planning();
    const meddled = await meddler.clara(['plan'], 'meddle');
    expect(meddled.code).toBe(1);
    expect(meddled.out).toContain('refused');
    expect(existsSync(join(meddler.s.dir, 'PLAN.md'))).toBe(false);
    expect((await meddler.json<{ count: number }>(['list'])).count).toBe(0);

    const crashed = await (await planning()).clara(['plan'], 'crash');
    expect(crashed.code).toBe(1);
    expect(crashed.out).toContain('The plan run ended without a plan (crashed).');
    expect(crashed.out).toContain('.clara/.local/runs/');
  });

  it('stops on Ctrl-C', async () => {
    const h = await planning();
    const result = await h.clara(['plan'], 'hang', {
      until: async (printed) => {
        while (!printed().includes('plans from the idea')) {
          await new Promise((r) => setTimeout(r, 50));
        }
        await new Promise((r) => setTimeout(r, 300));
      },
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain('Stopping the agent…');
    expect(result.out).toContain('You stopped the plan run.');
  });

  it('is not for an agent in a run, and needs an idea to plan from', async () => {
    const h = await planning('');
    const empty = await h.clara(['plan']);
    expect(empty.code).not.toBe(0);
    expect(empty.err).toContain('The idea is empty, so there is nothing to plan from.');

    const agent = await h.clara(['plan', '--as', 'agent:claude'], 'propose', {
      env: { CLARA_RUN: 'run-1' },
    });
    expect(agent.code).not.toBe(0);
    expect(agent.err).toContain('a run does not start more agents');
    expect(h.calls()).toEqual([]);
  });

  it('prints its help with the commands under it', async () => {
    const h = await planning('');
    const help = await h.clara(['plan', '--help']);
    expect(help.out).toContain('clara plan [flags]');
    expect(help.out).toContain('Commands under it');
    expect(help.out).toContain('plan apply [id]');
    const show = await h.clara(['plan', 'show']);
    expect(show.code).not.toBe(0);
    expect(show.err).toContain('clara plan');
  });
});
