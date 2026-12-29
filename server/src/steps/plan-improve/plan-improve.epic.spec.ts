import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AgentRunInput } from '../../agent/run/runner';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import type { StepName } from '../../contract/steps/steps';
import { VisitRepository } from '../../history/visits/visit.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { boot, result } from '../code-review/code-review.step.spec-helpers';
import { writeEnv } from '../implement/implement.step.spec-helpers';
import { BranchStep } from '../branch/branch.step';
import { PLAN_CHANGE, resultAnswer } from '../../testing/result-answer';
import { withPlan } from '../plan/record';
import { seedMigratedDatabase } from '../../testing/migrated-database.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { RepositoryAccess } from '../shared/git-work/repository-access';

const task = {
  title: 'Add the column',
  description: 'Adds it.',
  depends: [],
  files: ['a.ts'],
  proof: 'a.spec.ts',
  change: PLAN_CHANGE,
};
const stored = [{ ...task, id: 'column', status: 'pending' }];
const tasksAnswer = (title: string, depends: string[] = []): string =>
  resultAnswer('Done.', {
    summary: ['checked'],
    contract: [{ id: 'item-1', text: 'the column is called `split_on`', owner: 'a' }],
    tasks: [{ ...task, id: 'column', title, depends }],
    change: PLAN_CHANGE,
  });
const planAnswer = resultAnswer('Done.', { summary: ['one run'], plan: ['add the field'], change: PLAN_CHANGE });

/** A split run waiting at `start`, with `EPIC_EFFORT` as given. */
async function epicApp(
  key: string,
  epicEffort: string,
  answers: string[],
  start: StepName = 'plan-improve',
  planAgent = 'claude:opus-5.5-extra-high',
  options: { split?: 'auto' | 'off'; epicAt?: string; stored?: unknown[] } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-improve-epic-'));
  await writeEnv(root, undefined, {
    AGENTS_PLAN: planAgent,
    AGENTS_IMPLEMENT: 'claude:grok-4.7',
    AGENTS_REVIEW: 'claude:opus-5.5-extra-high',
    EPIC_EFFORT: epicEffort,
    SPLIT: options.split ?? 'auto',
  });
  mkdirSync(join(root, 'worktrees', key, 'billing-api'), { recursive: true });
  const agent = jest.fn();
  for (const answer of answers) agent.mockResolvedValueOnce(result(answer, 'plan-improve'));
  await seedMigratedDatabase(root);
  const app = await boot(root, agent);
  const runs = app.get(RunRepository);
  const documents = app.get(DocumentRepository);
  const seeded = await runs.begin(key, start);
  seeded.status = 'waiting';
  seeded.currentStep = start;
  seeded.epicAt = options.epicAt ?? null;
  await storeRun(runs, seeded);
  const unreviewed = { name: '', overview: '', items: ['add the field'], decision: null };
  await documents.putDocument(seeded, 'requirements', withPlan('{"prompt":"ship the field"}\n', unreviewed));
  await documents.putDocument(seeded, 'repos', 'billing-api\n');
  await documents.putDocument(seeded, 'subtasks', `${JSON.stringify(options.stored ?? stored)}\n`);
  await documents.putDocument(seeded, 'contract', '- the column is called `split`\n');
  const input = (call: number) => agent.mock.calls[call]?.[0] as AgentRunInput;
  const visit = () => app.get(PipelineService).step('plan-improve', key);
  const state = async () => ({
    run: await runs.findRun(key),
    subtasks: JSON.parse((await documents.latestBody(key, 'subtasks')) ?? '[]') as { title: string }[],
  });
  return { app, input, visit, state, runs };
}

describe('plan-improve step of an epic', () => {
  it('marks a fresh split and plans once more at the epic effort before any subtask exists', async () => {
    const { app, input, visit, state } = await epicApp('PROJ-70', 'xhigh', [
      tasksAnswer('First graph'),
      tasksAnswer('Checked graph'),
    ]);
    try {
      await visit();
      const marked = await state();
      expect(marked.run?.epicAt).toBeTruthy();
      expect(marked.run?.currentStep).toBe('plan-improve');
      expect(marked.subtasks.map((item) => item.title)).toEqual(['First graph']);
      expect(input(0).effort).toBe('high');

      const second = await visit();
      expect(second.exitCode).toBe(0);
      expect(input(1).effort).toBe('xhigh');
      expect(input(1).prompt).toContain('First graph');
      const after = await state();
      expect(after.run?.currentStep).toBe('branch');
      expect(after.run?.epicAt).toBeTruthy();
      expect(after.subtasks.map((item) => item.title)).toEqual(['Checked graph']);
    } finally {
      await app.close();
    }
  });

  it('plans once more when the epic effort is higher than the effort that ran', async () => {
    const { app, input, visit } = await epicApp(
      'PROJ-75',
      'xhigh',
      [tasksAnswer('First graph'), tasksAnswer('Checked graph')],
      'plan-improve',
      'claude:claude-opus-5-5:high',
    );
    try {
      await visit();
      await visit();
      expect(input(0).effort).toBe('high');
      expect(input(1).effort).toBe('xhigh');
    } finally {
      await app.close();
    }
  });

  it.each(['claude:claude-opus-5-5:xhigh', 'claude:claude-opus-5-5:max'])(
    'goes on with no second visit when the epic effort is equal or lower (%s)',
    async (planAgent) => {
      const { app, visit, state } = await epicApp(
        'PROJ-76',
        'xhigh',
        [tasksAnswer('First graph')],
        'plan-improve',
        planAgent,
      );
      try {
        await visit();
        const after = await state();
        expect(after.run?.epicAt).toBeTruthy();
        expect(after.run?.currentStep).toBe('branch');
        expect(after.subtasks.map((item) => item.title)).toEqual(['First graph']);
      } finally {
        await app.close();
      }
    },
  );

  it('keeps the mark and the started tasks of an epic when the server SPLIT is off', async () => {
    const started = [{ ...stored[0], status: 'running' }];
    // A started task keeps its contract, so the answer repeats the stored text.
    const same = resultAnswer('Done.', {
      summary: ['checked'],
      contract: [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }],
      tasks: [{ ...task, id: 'column', title: 'Add the column', depends: [] }],
      change: PLAN_CHANGE,
    });
    const { app, visit, state } = await epicApp('PROJ-77', 'xhigh', [same], 'plan-improve', undefined, {
      split: 'off',
      epicAt: '2026-01-01T00:00:00.000Z',
      stored: started,
    });
    try {
      await visit();
      const after = await state();
      expect(after.run?.epicAt).toBe('2026-01-01T00:00:00.000Z');
      expect(after.run?.currentStep).toBe('branch');
      expect(after.subtasks.map((item) => item.title)).toEqual(['Add the column']);
    } finally {
      await app.close();
    }
  });

  it('runs the same checks on the extra visit', async () => {
    const { app, visit, state } = await epicApp('PROJ-71', 'xhigh', [
      tasksAnswer('First graph'),
      ...Array.from({ length: 3 }, () => tasksAnswer('Broken', ['nope'])),
    ]);
    try {
      await visit();
      const second = await visit();
      expect(second.exitCode).toBe(1);
      expect(second.message).toContain('task column depends on unknown task nope');
      expect((await state()).subtasks.map((item) => item.title)).toEqual(['First graph']);
    } finally {
      await app.close();
    }
  });

  it('accepts an answer that keeps a started task as stored when its repository was marked after it started', async () => {
    const started = { ...task, id: 'column', status: 'running', files: ['billing-api/a.ts'] };
    const keeping = resultAnswer('Done.', {
      summary: ['checked'],
      contract: [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }],
      tasks: [{ ...task, id: 'column', files: ['billing-api/a.ts'] }],
      change: PLAN_CHANGE,
    });
    const { app, visit } = await epicApp('PROJ-73', 'xhigh', [keeping], 'plan-improve', undefined, {
      stored: [started],
    });
    try {
      jest.spyOn(app.get(RepositoryAccess), 'readOnlyAmong').mockResolvedValue(['billing-api']);

      expect(await visit()).toMatchObject({ exitCode: 0 });
    } finally {
      await app.close();
    }
  });

  it('refuses an answer that gives a task not started a file of a read-only repository, with the reason', async () => {
    const moving = resultAnswer('Done.', {
      summary: ['checked'],
      contract: [{ id: 'item-1', text: 'the column is called `split`', owner: 'a' }],
      tasks: [{ ...task, id: 'column', files: ['billing-api/a.ts'] }],
      change: PLAN_CHANGE,
    });
    const { app, visit, input } = await epicApp('PROJ-74', 'xhigh', [moving, tasksAnswer('First graph')]);
    try {
      jest.spyOn(app.get(RepositoryAccess), 'readOnlyAmong').mockResolvedValue(['billing-api']);

      await visit();

      expect(input(1).prompt).toContain(
        'billing-api/a.ts: the repository billing-api is read only and the file cannot be changed',
      );
    } finally {
      await app.close();
    }
  });

  it('turns a split back into one plan and clears the mark', async () => {
    const { app, visit, state } = await epicApp('PROJ-72', 'xhigh', [tasksAnswer('First graph'), planAnswer]);
    try {
      await visit();
      await visit();
      const after = await state();
      expect(after.run?.epicAt).toBeNull();
      expect(after.run?.currentStep).toBe('branch');
      expect(after.subtasks).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('marks the epic and routes next when EPIC_EFFORT is empty', async () => {
    const { app, visit, state } = await epicApp('PROJ-73', '', [tasksAnswer('First graph')]);
    try {
      await visit();
      const after = await state();
      expect(after.run?.epicAt).toBeTruthy();
      expect(after.run?.currentStep).toBe('branch');
    } finally {
      await app.close();
    }
  });

  it('goes from plan through the epic pass of plan-improve to branch', async () => {
    const { app, input, state, runs } = await epicApp(
      'PROJ-74',
      'xhigh',
      [tasksAnswer('First graph'), tasksAnswer('Checked graph')],
      'plan',
    );
    try {
      jest.spyOn(app.get(BranchStep), 'execute').mockResolvedValue({ exitCode: 0, message: 'branch' });
      await app.get(PipelineService).runThrough('PROJ-74');
      const run = await runs.findRun('PROJ-74');
      const visited = (await app.get(VisitRepository).listStats(run!.id)).map((item) => item.step);
      expect(visited).toEqual(['plan', 'plan-improve', 'plan-improve']);
      expect(input(1).effort).toBe('xhigh');
      expect(run?.epicAt).toBeTruthy();
      expect(run?.currentStep).toBe('branch');
      expect((await state()).subtasks.map((item) => item.title)).toEqual(['Checked graph']);
    } finally {
      await app.close();
    }
  });
});
