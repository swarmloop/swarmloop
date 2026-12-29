import { storeRun } from '../../../testing/store-run.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { RunRebase } from '../../../steps/run-rebase';
import { REASON } from '../../../contract/states/run-state';
import { storedState, writeRunState } from '../../../history/run-state';
import {
  child,
  KEY as PARENT,
  pass,
  seedParent,
  settle,
  task,
  world,
} from '../../../steps/implement/split-implement.spec-helpers';
import { countOneStep, drive, installScripts } from './run-driver.spec-helpers';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { HELD_ACTION } from '../../../steps/contract/route';
import { textDocument } from '../../../steps/shared/visits/handoff';
import { RunMoves } from '../../../steps/shared/base-moves/run-moves';
import { RunStop } from '../../../agent/run/stop';
import { haltSignal, runInHaltScope } from '../../../core/runtime/halt-scope';
import { SubtaskPort } from '../../subtasks/port';
import { ReportRefresh } from '../../../steps/shared/reports/report-refresh';
import { createTestApp } from '../../../testing/test-app';
import { PipelineService } from '../../pipeline.service';
import { ProjectAppendService } from '../../../steps/prepare/project-append.service';
import { STEPS } from '../../../contract/steps/steps';

describe('run driver blocks', () => {
  it('blocks a review return loop at MAX_RETURNS with LOOP_LIMIT and offers Resume', async () => {
    const { state, reason, actions } = await drive(
      { 'code-review': () => ({ outcome: 'waiting', exitCode: 0, moveTo: 'implement' }) },
      { auto: true },
      undefined,
      { MAX_RETURNS: '3' },
    );
    expect(state).toBe('waiting');
    expect(reason?.code).toBe('LOOP_LIMIT');
    expect(reason?.message).toBe(`checks ran 3 times (MAX_RETURNS). ${HELD_ACTION}`);
    expect(actions).toContain('resume');
  });

  it('blocks a run over the spend limit with SPEND_LIMIT and offers Resume', async () => {
    const { state, reason, actions, result } = await drive(
      {
        requirements: (_visit, ctx) => {
          ctx.opened.run.spentUsd = 30;
          return { outcome: 'ok', exitCode: 0, visit: { usd: 30 } };
        },
      },
      { auto: true },
      undefined,
      { MAX_RUN_USD: '25' },
    );
    expect(state).toBe('waiting');
    expect(reason?.code).toBe('SPEND_LIMIT');
    expect(reason?.message).toBe(
      'spent $30.00 of MAX_RUN_USD $25.00. Resume runs the step past the limit; a higher MAX_RUN_USD lets the run go on by itself',
    );
    expect(result.message).toContain('is over the spend limit');
    expect(actions).toContain('resume');
  });

  it('relaunches a failed step at once and ends failed, not blocked', async () => {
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
      { MAX_LAUNCHES: '3' },
    );
    expect(state).toBe('failed');
    expect(launches).toBe(3);
  });

  it('relaunches a failed step once and goes on when the relaunch succeeds', async () => {
    let launches = 0;
    const { state, trace } = await drive(
      {
        research: () => {
          launches += 1;
          return launches === 1 ? { outcome: 'failed', exitCode: 1 } : { outcome: 'ok', exitCode: 0 };
        },
      },
      { auto: true },
      undefined,
      { MAX_LAUNCHES: '3' },
    );
    expect(launches).toBe(2);
    expect(trace.visits.filter((visit) => visit.step === 'research').map((visit) => visit.status)).toEqual([
      'failed',
      'done',
    ]);
    expect(state).not.toBe('failed');
  });
});

describe('run driver of a server that left its runs', () => {
  it('opens no next step after the step that ends once the leave mark is stored, and writes no failed state', async () => {
    const app = await createTestApp();
    try {
      installScripts(
        app,
        {
          requirements: async () => {
            await app.app.get(RunRepository).leaveOwned();
            return { outcome: 'ok', exitCode: 0 };
          },
        },
        STEPS.filter((name) => name !== 'done'),
      );

      await app.app.get(PipelineService).runThrough('PROJ-1', { auto: true });

      const run = (await app.app.get(RunRepository).findRun('PROJ-1'))!;
      expect((await app.app.get(VisitRepository).listStats(run.id)).map((visit) => visit.step)).toEqual([
        'requirements',
      ]);
      expect(run.status).not.toBe('failed');
      expect(run.leftAt).not.toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe('run driver with a question only the backlog planner holds', () => {
  it('runs the asking step once and ends the drive, since no plan chat entry waits for a planner turn', async () => {
    let launches = 0;
    const { state, reason } = await drive(
      {
        plan: () => {
          launches += 1;
          return { outcome: 'waiting', exitCode: 0, code: REASON.asksPlanner };
        },
      },
      { auto: true },
    );
    expect(launches).toBe(1);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe(REASON.asksPlanner);
  });
});

describe('run driver jumps to the step that just finished', () => {
  it('runs plan-improve again when it jumps to itself, and goes on past it', async () => {
    let visits = 0;
    const { state, reason } = await drive(
      {
        'plan-improve': () => {
          visits += 1;
          return visits === 1 ? { outcome: 'ok', exitCode: 0, moveTo: 'plan-improve' } : { outcome: 'ok', exitCode: 0 };
        },
      },
      { auto: true },
    );
    expect(visits).toBe(2);
    expect([state, reason?.on]).toEqual(['waiting', 'merge']);
  });

  it('stops for a person when a step waits on itself', async () => {
    let visits = 0;
    const { state } = await drive(
      {
        research: () => {
          visits += 1;
          return { outcome: 'waiting', exitCode: 0 };
        },
      },
      { auto: true },
    );
    expect(visits).toBe(1);
    expect(state).toBe('waiting');
  });
});

describe('the queries of one step of a run', () => {
  /** A read of all the visit stats of the run, which is how the driver reads a hop's stats. */
  const statsReads = (sources: string[]) =>
    sources.filter((text) =>
      /FROM "step_stats" "StepStatEntity" WHERE \(\("StepStatEntity"."run_id" = \$1\)\) ORDER BY "StepStatEntity"."id" ASC$/.test(
        text,
      ),
    );

  it('sends no repeated query and no query for each of its five inputs, and stays within the 15 of a step', async () => {
    const { result, findings } = await countOneStep();

    expect(result.message).toContain('requirements waiting');
    expect(findings.filter((found) => found.operation === 'step requirements')).toEqual([]);
  });

  it('stores the five inputs of the step with one insert of its events', async () => {
    const { sources, events } = await countOneStep();

    expect(events.filter((event) => event.kind === 'input.received')).toHaveLength(5);
    expect(sources.filter((text) => text.includes('INSERT INTO step_events'))).toHaveLength(2);
  });

  it('reads the visit stats once before the step and once after it, for the loop mark, the next hop and the answer errors', async () => {
    const { sources } = await countOneStep({});

    expect(statsReads(sources)).toHaveLength(2);
  });
});

describe('run driver relaunch after an answer error', () => {
  const errors = [
    'items: "items" is required',
    'the result block is not valid JSON: Unexpected token \'n\', "{\nnope\n" is not valid JSON',
    '  indented: kept as written',
  ];
  const failedOn = (answerErrors?: string[]) => ({
    outcome: 'failed' as const,
    exitCode: 1,
    ...(answerErrors
      ? {
          visit: {
            documents: [textDocument(ARTIFACTS.answerErrors.kind, ARTIFACTS.answerErrors.format(answerErrors))],
          },
        }
      : {}),
  });

  it('gives the relaunch the errors of the answer the visit failed on, and none after a failure that was not one', async () => {
    const seen: (string[] | undefined)[] = [];
    await drive(
      {
        research: (visit, ctx) => {
          seen.push(ctx.options.answerErrors);
          return visit === 1 ? failedOn(errors) : failedOn();
        },
      },
      { auto: true },
    );
    expect(seen).toEqual([undefined, errors, undefined]);
  });

  it('gives a visit that follows a successful one no errors', async () => {
    const seen: (string[] | undefined)[] = [];
    await drive(
      {
        research: (visit, ctx) => {
          seen.push(ctx.options.answerErrors);
          return visit === 1 ? failedOn(errors) : { outcome: 'ok', exitCode: 0 };
        },
      },
      { auto: true },
    );
    expect(seen).toEqual([undefined, errors]);
  });
});

describe('run driver and the parent of a subtask', () => {
  it('Resume of a blocked subtask runs a parent pass at once, while the subtask still works', async () => {
    const { app } = await world();
    try {
      await seedParent(app, [task('a'), task('b', ['a'])]);
      await pass(app);
      const blocked = await child(app, 'a');
      writeRunState(blocked, {
        status: 'waiting',
        currentStep: 'research',
        reason: { code: 'LOOP_LIMIT', message: 'research ran 3 times (MAX_RETURNS); Resume starts another round' },
      });
      await storeRun(app.app.get(RunRepository), blocked);
      await pass(app);
      expect(storedState((await app.app.get(RunRepository).findRun(PARENT))!).state).toBe('waiting');

      let parentDuringVisit: string | null = null;
      installScripts(
        app,
        {
          research: async () => {
            await app.settled();
            parentDuringVisit = storedState((await app.app.get(RunRepository).findRun(PARENT))!).state;
            return { outcome: 'waiting', exitCode: 0 };
          },
        },
        ['research'],
      );
      await app.pipeline.runThrough(`${PARENT}-a`);
      await settle(app);

      expect(parentDuringVisit).toBe('waiting');
    } finally {
      await app.close();
    }
  });

  it('takes the rebase a working subtask was sent before its next step, and goes on at the step the rebase chose', async () => {
    const { app } = await world();
    try {
      await seedParent(app, [task('a')]);
      await pass(app);
      const run = await child(app, 'a');
      writeRunState(run, { status: 'waiting', currentStep: 'research' });
      await storeRun(app.app.get(RunRepository), run);
      await app.app.get(DocumentRepository).putDocument(run, 'pending_rebase', 'rebased onto the epic after b merged');
      jest.spyOn(app.app.get(RunRebase), 'rebase').mockImplementation(async (key) => {
        const moved = (await app.app.get(RunRepository).findRun(key))!;
        writeRunState(moved, { status: 'waiting', currentStep: 'implement' });
        await storeRun(app.app.get(RunRepository), moved);
        return 'start';
      });
      const ran: string[] = [];
      const visit = (name: string) => () => {
        ran.push(name);
        return { outcome: 'waiting' as const, exitCode: 0 };
      };
      installScripts(app, { research: visit('research'), implement: visit('implement') }, ['research', 'implement']);

      await app.pipeline.runThrough(`${PARENT}-a`);
      await settle(app);

      expect(ran[0]).toBe('implement');
      expect(ran).not.toContain('research');
      expect(await app.app.get(DocumentRepository).latestBody(`${PARENT}-a`, 'pending_rebase')).toBe('');
    } finally {
      await app.close();
    }
  });

  it('makes the hop that takes a rebase a new round of an automatic run: the loop mark is the relaunched visit', async () => {
    const { app } = await world();
    try {
      await seedParent(app, [task('a')]);
      await pass(app);
      const run = await child(app, 'a');
      writeRunState(run, { status: 'waiting', currentStep: 'research' });
      await storeRun(app.app.get(RunRepository), run);
      await app.app.get(DocumentRepository).putDocument(run, 'pending_rebase', 'rebased onto the epic after b merged');
      jest.spyOn(app.app.get(RunRebase), 'rebase').mockImplementation(async (key) => {
        const moved = (await app.app.get(RunRepository).findRun(key))!;
        writeRunState(moved, { status: 'waiting', currentStep: 'implement' });
        await storeRun(app.app.get(RunRepository), moved);
        return 'start';
      });
      installScripts(app, { implement: () => ({ outcome: 'waiting', exitCode: 0 }) }, ['implement']);

      await app.pipeline.runThrough(`${PARENT}-a`, { auto: true });
      await settle(app);

      const stats = await app.app.get(VisitRepository).listStats(run.id);
      const relaunched = stats.find((stat) => stat.step === 'implement')!;
      expect(await app.app.get(DocumentRepository).latestBody(`${PARENT}-a`, 'loop_mark')).toBe(`${relaunched.id}\n`);
    } finally {
      await app.close();
    }
  });
});

describe('run driver and the moves of its run', () => {
  it('starts no step while a move of the run is in flight, and opens the step once it ended', async () => {
    const app = await createTestApp();
    try {
      const events: string[] = [];
      installScripts(
        app,
        {
          requirements: () => {
            events.push('step');
            return { outcome: 'waiting', exitCode: 0 };
          },
        },
        STEPS.filter((name) => name !== 'done'),
      );
      const moves = app.app.get(RunMoves);
      const settled = moves.whenNoMove.bind(moves);
      let reached!: () => void;
      const atGate = new Promise<void>((resolve) => (reached = resolve));
      jest.spyOn(moves, 'whenNoMove').mockImplementation((key, signal) => {
        reached();
        return settled(key, signal);
      });
      let release!: () => void;
      void moves.track(
        'PROJ-1',
        new Promise<void>((resolve) => (release = resolve)).then(() => void events.push('move ended')),
      );

      const driving = app.app.get(PipelineService).runThrough('PROJ-1', { auto: true });
      await Promise.race([atGate, driving]);
      expect(events).toEqual([]);
      release();
      await driving;

      expect(events).toEqual(['move ended', 'step']);
    } finally {
      await app.close();
    }
  });

  it('leaves the drive when the run halts while a move of it never ends, and starts no step', async () => {
    const app = await createTestApp();
    try {
      const ran: string[] = [];
      installScripts(
        app,
        {
          requirements: () => {
            ran.push('step');
            return { outcome: 'waiting', exitCode: 0 };
          },
        },
        STEPS.filter((name) => name !== 'done'),
      );
      const moves = app.app.get(RunMoves);
      const runStop = app.app.get(RunStop);
      const settled = moves.whenNoMove.bind(moves);
      let reached!: () => void;
      const atWait = new Promise<void>((resolve) => (reached = resolve));
      const passed: [string, AbortSignal | undefined][] = [];
      jest.spyOn(moves, 'whenNoMove').mockImplementation((key, signal) => {
        passed.push([key, signal]);
        reached();
        return settled(key, signal);
      });
      void moves.track('PROJ-1', new Promise<void>(() => undefined));

      const driving = app.app.get(PipelineService).runThrough('PROJ-1', { auto: true });
      await atWait;
      runStop.halt('PROJ-1', { by: 'a person' });
      await driving;

      expect(ran).toEqual([]);
      expect(passed[0]?.[0]).toBe('PROJ-1');
      // The move waited on the halt the Stop raised: release clears the run's halt, so only the signal it was given proves it.
      expect(passed[0]?.[1]?.aborted).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('reads the run as stepping from before its start does anything until its step ends, so a move sent then is queued', async () => {
    const app = await createTestApp();
    try {
      installScripts(
        app,
        { requirements: () => ({ outcome: 'waiting', exitCode: 0 }) },
        STEPS.filter((name) => name !== 'done'),
      );
      const moves = app.app.get(RunMoves);
      const flush = app.app.get(ProjectAppendService).flush.bind(app.app.get(ProjectAppendService));
      const seen: boolean[] = [];
      jest.spyOn(app.app.get(ProjectAppendService), 'flush').mockImplementation(async (key) => {
        seen.push(moves.stepping(key));
        return flush(key);
      });

      await app.app.get(PipelineService).runThrough('PROJ-1', { auto: true });

      expect(seen).toEqual([true]);
      expect(moves.stepping('PROJ-1')).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe('run driver and the halt signal of its steps', () => {
  it('runs a step under the signal of its run and its snapshot update under none, even when driven from another halt', async () => {
    const app = await createTestApp();
    try {
      const runStop = app.app.get(RunStop);
      const stepSignals: (AbortSignal | undefined)[] = [];
      const snapshotSignals: (AbortSignal | undefined)[] = [];
      installScripts(
        app,
        {
          requirements: () => {
            stepSignals.push(haltSignal());
            return { outcome: 'waiting', exitCode: 0 };
          },
        },
        STEPS.filter((name) => name !== 'done'),
      );
      jest.spyOn(app.app.get(ReportRefresh), 'refresh').mockImplementation(async () => {
        snapshotSignals.push(haltSignal());
      });

      await runInHaltScope(runStop.signal('PROJ-9'), () =>
        app.app.get(PipelineService).runThrough('PROJ-1', { auto: true }),
      );

      expect(stepSignals).toHaveLength(1);
      expect(stepSignals[0]).toBe(runStop.signal('PROJ-1'));
      expect(snapshotSignals).toEqual([undefined]);
    } finally {
      await app.close();
    }
  });

  it('tells the parent of a subtask, when the step opens and when it ends, with no signal of the step', async () => {
    const app = await createTestApp();
    try {
      const runStop = app.app.get(RunStop);
      const subtasks = app.app.get(SubtaskPort);
      jest.spyOn(subtasks, 'leavingKey').mockResolvedValue('wake-1');
      const notified: { wake: string | undefined; signal: AbortSignal | undefined }[] = [];
      jest.spyOn(subtasks, 'notifyParent').mockImplementation(async (_key, wake) => {
        notified.push({ wake, signal: haltSignal() });
      });
      installScripts(
        app,
        { requirements: () => ({ outcome: 'waiting', exitCode: 0 }) },
        STEPS.filter((name) => name !== 'done'),
      );

      await runInHaltScope(runStop.signal('PROJ-9'), () =>
        app.app.get(PipelineService).runThrough('PROJ-1', { auto: true }),
      );

      expect(notified.some((item) => item.wake === 'wake-1')).toBe(true);
      expect(notified.filter((item) => item.signal !== undefined)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
