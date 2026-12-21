import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as activity from '../../../library/ops/activity.js';
import * as asks from '../../../library/ops/asks.js';
import * as attachments from '../../../library/ops/attachments.js';
import * as board from '../../../library/ops/board.js';
import * as brain from '../../../library/ops/brain.js';
import * as chats from '../../../library/ops/chats.js';
import * as context from '../../../library/ops/context.js';
import { DOORS } from '../../../library/ops/define.js';
import * as doctor from '../../../library/ops/doctor.js';
import * as importer from '../../../library/ops/import.js';
import * as insights from '../../../library/ops/insights.js';
import * as knowledge from '../../../library/ops/knowledge.js';
import * as plan from '../../../library/ops/plan.js';
import * as project from '../../../library/ops/project.js';
import * as prs from '../../../library/ops/prs.js';
import { findOperation, OPERATIONS, operationsFor } from '../../../library/ops/registry.js';
import * as routines from '../../../library/ops/routines.js';
import * as runReads from '../../../library/ops/run-reads.js';
import * as runs from '../../../library/ops/runs.js';
import * as scan from '../../../library/ops/scan.js';
import * as sprints from '../../../library/ops/sprints.js';
import * as sync from '../../../library/ops/sync.js';
import * as templates from '../../../library/ops/templates.js';
import * as tickets from '../../../library/ops/tickets.js';
import * as time from '../../../library/ops/time.js';
import * as workflow from '../../../library/ops/workflow.js';

function looksLikeOperation(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'run' in value && 'doors' in value;
}

describe('the operations registry', () => {
  it('lists every operation the modules define, once each', () => {
    const modules = [
      activity,
      asks,
      attachments,
      board,
      brain,
      chats,
      context,
      doctor,
      insights,
      knowledge,
      plan,
      project,
      prs,
      runReads,
      runs,
      routines,
      importer,
      scan,
      sprints,
      sync,
      templates,
      tickets,
      time,
      workflow,
    ];
    const defined = modules.flatMap((module) => Object.values(module).filter(looksLikeOperation));
    expect(new Set(OPERATIONS)).toEqual(new Set(defined));
    const names = OPERATIONS.map((operation) => operation.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('names, titles and describes each one the same way', () => {
    for (const operation of OPERATIONS) {
      const { name, title, description } = operation;
      expect(name, name).toMatch(/^[a-z]+\.[a-z_]+$/);
      expect(title, name).toMatch(/^[A-Z][a-z]+ [^.]*[^.\s]$/);
      expect(title.length, name).toBeLessThanOrEqual(60);
      expect(description, name).toMatch(/^[A-Z`].{30,}[.)]$/s);
    }
  });

  it('keeps the system out of the callers, and offers MCP only what agents may call', () => {
    for (const operation of OPERATIONS) {
      expect(operation.callers.length, operation.name).toBeGreaterThan(0);
      expect(operation.callers, operation.name).not.toContain('system');
      for (const door of operation.doors) expect(DOORS).toContain(door);
      if (operation.doors.includes('mcp')) {
        expect(operation.callers, operation.name).toContain('agent');
      }
    }
  });

  it('marks reads as reads, and keeps board-level flags off them', () => {
    for (const operation of OPERATIONS.filter((candidate) => candidate.readOnly)) {
      expect(operation.undoable, operation.name).toBeUndefined();
      expect(operation.createsBoard, operation.name).toBeUndefined();
      expect(operation.migratesBoard, operation.name).toBeUndefined();
    }
  });

  it('hides only the operations the library calls itself', () => {
    // verify.record stores check results that Clara ran; an agent must not be able to
    // report `passed: true` for checks that never ran (D-033). run.start and run.finish
    // record runs the conductor made, with the spend it measured (D-103). sync.apply reads
    // the git history of the checkout it runs in, so only `clara sync` and the git hooks that
    // call it run it there (D-129, D-130). session.begin and session.end record the chats
    // `clara start` opens and closes (D-158). ticket.merged approves a ticket whose pull request
    // gh says is merged, so no caller can claim a merge GitHub did not see (D-162).
    expect(
      OPERATIONS.filter((operation) => operation.doors.length === 0).map((op) => op.name),
    ).toEqual([
      'verify.record',
      'ticket.merged',
      'sync.apply',
      'run.start',
      'run.finish',
      'session.begin',
      'session.end',
    ]);
  });

  it('describes every input and output as JSON Schema, for MCP, REST and the docs', () => {
    for (const operation of OPERATIONS) {
      const input = z.toJSONSchema(operation.input as z.ZodType, { io: 'input' });
      const output = z.toJSONSchema(operation.output as z.ZodType, { io: 'output' });
      expect(input.type, operation.name).toBe('object');
      expect(output.type, operation.name).toBe('object');
    }
  });

  it('finds an operation by name, and lists what each door offers', () => {
    expect(findOperation('ticket.claim')?.title).toBe('Claim a ticket');
    expect(findOperation('ticket.delete')).toBeUndefined();
    // Every operation but the seven the library keeps to itself, run.ask, which only an
    // agent's CLI calls, inside a run (D-107), session.open, which only the board's Start
    // button asks for (D-159), and brain.pull, which only the brain's Refresh asks for (D-165).
    const sdk = operationsFor('sdk');
    expect(sdk).toHaveLength(OPERATIONS.length - 10);
    expect(OPERATIONS.filter((op) => op.doors.join() === 'mcp').map((op) => op.name)).toEqual([
      'run.ask',
    ]);
    expect(
      OPERATIONS.filter((op) => op.doors.join() === 'rest')
        .map((op) => op.name)
        .sort(),
    ).toEqual(['brain.pull', 'session.open']);
    expect(operationsFor('mcp').map((operation) => operation.name)).not.toContain('config.set');
  });
});
