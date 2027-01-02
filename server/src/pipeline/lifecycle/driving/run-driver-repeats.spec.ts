import { storedState, writeRunState } from '../../../history/run-state';
import { RunRepository } from '../../../history/runs/run.repository';
import { Clock } from '../../../core/clock';
import { StepRegistry } from '../../../steps/step.registry';
import type { Step } from '../../../steps/step';
import { STEPS } from '../../../contract/steps/steps';
import { createTestApp } from '../../../testing/test-app';
import { PlannerTurns } from '../../planner/turns';
import { PipelineService } from '../../pipeline.service';
import { drive, driveStarts, installScripts, KEY, type Script } from './run-driver.spec-helpers';

const back: Script = () => ({ outcome: 'waiting', exitCode: 0, moveTo: 'implement' });
const jumpTo =
  (step: 'implement' | 'commit' | 'plan'): Script =>
  () => ({ outcome: 'ok', exitCode: 0, moveTo: step });

describe('run driver: a drive is not stopped by its number of steps', () => {
  it('goes on past 42 turns to the end in one drive when commit sends work back within its limit', async () => {
    const { state, reason, trace } = await drive(
      { commit: (visit) => (visit <= 8 ? back(visit, null as never) : { outcome: 'ok', exitCode: 0 }) },
      { auto: true },
    );
    expect(trace.visits.length).toBeGreaterThan(42);
    expect(reason?.code).toBe('READY_TO_MERGE');
    expect(state).toBe('waiting');
  });

  it('is not stopped by more implement visits than MAX_RETURNS when other steps run between them', async () => {
    const { state, reason, trace } = await drive(
      {
        implement: (visit) => (visit <= 2 ? jumpTo('commit')(visit, null as never) : { outcome: 'ok', exitCode: 0 }),
        commit: (visit) => (visit <= 2 ? back(visit, null as never) : { outcome: 'ok', exitCode: 0 }),
        'code-review': (visit) => (visit <= 2 ? back(visit, null as never) : { outcome: 'ok', exitCode: 0 }),
      },
      { auto: true },
      undefined,
      { MAX_RETURNS: '3' },
    );
    expect(trace.visits.filter((visit) => visit.step === 'implement')).toHaveLength(5);
    expect(reason?.code).toBe('READY_TO_MERGE');
    expect(state).toBe('waiting');
  });

  it('is not stopped by an epic-like run whose waiting step is started more often than MAX_RETURNS', async () => {
    const starts = Array.from({ length: 12 }, () => ({ auto: true }));
    const { launches, reason } = await driveStarts({ implement: () => ({ outcome: 'waiting', exitCode: 0 }) }, starts, {
      MAX_RETURNS: '3',
    });
    expect(reason?.code).not.toBe('LOOP_LIMIT');
    expect(launches('implement')).toBeGreaterThan(3);
  });

  it('reaches its end with commit visits past MAX_RETURNS that went on, and returns of each kind', async () => {
    const { state, reason, trace } = await drive(
      {
        research: (visit) => (visit === 1 ? { outcome: 'failed', exitCode: 1 } : { outcome: 'ok', exitCode: 0 }),
        implement: (visit) => (visit <= 1 ? { outcome: 'ok', exitCode: 0 } : jumpTo('commit')(visit, null as never)),
        checks: (visit) => (visit === 1 ? back(visit, null as never) : { outcome: 'ok', exitCode: 0 }),
        commit: (visit) => (visit === 3 ? back(visit, null as never) : { outcome: 'ok', exitCode: 0 }),
        'merge-request': (visit) =>
          visit <= 11 ? jumpTo('implement')(visit, null as never) : { outcome: 'ok', exitCode: 0 },
      },
      { auto: true },
    );
    expect(trace.visits.filter((visit) => visit.step === 'commit' && visit.status === 'done').length).toBeGreaterThan(
      10,
    );
    expect(reason?.code).toBe('READY_TO_MERGE');
    expect(state).toBe('waiting');
  });
});

describe('run driver: each cycle stops with LOOP_LIMIT naming its step', () => {
  const env = { MAX_RETURNS: '3', MAX_RUN_USD: '0' };

  it('stops commit sending work back to implement with no checks or review between', async () => {
    const { state, reason } = await drive(
      { implement: jumpTo('commit'), commit: back },
      { auto: true },
      undefined,
      env,
    );
    expect(state).toBe('waiting');
    expect(reason?.code).toBe('LOOP_LIMIT');
    expect(reason?.message).toContain('commit sent work back 3 times (MAX_RETURNS)');
  });

  it('stops implement jumping to implement', async () => {
    const { state, reason } = await drive({ implement: jumpTo('implement') }, { auto: true }, undefined, env);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe('LOOP_LIMIT');
    expect(reason?.message).toContain('implement ran 3 times in a row (MAX_RETURNS)');
  });

  it('stops plan jumping to plan', async () => {
    const { state, reason } = await drive({ plan: jumpTo('plan') }, { auto: true }, undefined, env);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe('LOOP_LIMIT');
    expect(reason?.message).toContain('plan ran 3 times in a row (MAX_RETURNS)');
  });

  it('stops a step that keeps asking its planner and is answered', async () => {
    const app = await createTestApp({ env });
    try {
      const steps = installScripts(
        app,
        { implement: () => ({ outcome: 'waiting', exitCode: 0, code: 'ASKS_PLANNER' }) },
        STEPS.filter((name) => name !== 'done'),
      );
      // The question is taken to the planner on every wait, and its answer leaves nothing pending for the next turn.
      const turns = app.app.get(PlannerTurns);
      let taken = 0;
      turns.hasQuestion = async () => {
        const asked = steps.get('implement')?.count ?? 0;
        if (asked <= taken) return false;
        taken = asked;
        return true;
      };
      turns.raise = async () => false;
      turns.next = async () => null;

      await app.app.get(PipelineService).runThrough(KEY, { auto: true });

      const run = await app.app.get(RunRepository).findRun(KEY);
      expect(steps.get('implement')?.count).toBe(3);
      expect(storedState(run!).reason).toMatchObject({ code: 'LOOP_LIMIT' });
      expect(storedState(run!).reason?.message).toContain('implement ran 3 times in a row');
    } finally {
      await app.close();
    }
  });

  it('stops a failed step that stores no visit, though launches are left', async () => {
    const app = await createTestApp({ env: { ...env, MAX_LAUNCHES: '100' } });
    try {
      installScripts(
        app,
        {},
        STEPS.filter((name) => name !== 'done' && name !== 'research'),
      );
      const runs = app.app.get(RunRepository);
      const clock = app.app.get(Clock);
      let launches = 0;
      const stub = {
        missingInput: async () => null,
        execute: async (key: string) => {
          launches += 1;
          await runs.begin(key, 'research');
          await runs.change(key, (row) => writeRunState(row, { status: 'failed', at: clock.iso() }));
          return { exitCode: 1, message: 'failed' };
        },
      } as unknown as Step;
      const registry = app.app.get<{ get(name: string): Step | null }>(StepRegistry);
      const original = registry.get.bind(registry);
      registry.get = (name) => (name === 'research' ? stub : original(name));

      await app.app.get(PipelineService).runThrough(KEY, { auto: true });

      const run = await runs.findRun(KEY);
      expect(launches).toBe(3);
      expect(run?.status).not.toBe('running');
      expect(run?.currentStep).toBe('research');
      expect(storedState(run!).reason).toMatchObject({ code: 'LOOP_LIMIT' });
      expect(storedState(run!).reason?.message).toContain('research ran 3 times in a row');
    } finally {
      await app.close();
    }
  });

  it('launches a failing step MAX_LAUNCHES times though MAX_RETURNS is lower', async () => {
    let launches = 0;
    const { state } = await drive(
      {
        research: () => {
          launches += 1;
          return { outcome: 'failed', exitCode: 1 };
        },
      },
      { auto: true },
      undefined,
      { MAX_RETURNS: '1', MAX_LAUNCHES: '3' },
    );
    expect(launches).toBe(3);
    expect(state).toBe('failed');
  });
});
