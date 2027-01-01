import { DataSource } from 'typeorm';
import type { LiveChange } from '../live/change';
import { LiveHub } from '../live/live.hub';
import { STEPS } from '../contract/steps/steps';
import { RunEntity, StepStatEntity } from './entities';
import { repositoryDatabase, repositoryVisit } from './repository.spec-helpers';
import { RunRepository } from './runs/run.repository';
import { writeRunState } from './run-state';
import { VisitRepository } from './visits/visit.repository';
import {
  followRun,
  latestStatuses,
  removeOpen,
  setAgain,
  setOpenStatus,
  settleOpen,
  StepStatuses,
  storeFinishedVisit,
  tellStatuses,
  visitWord,
  type StatusFacts,
} from './step-status';

const AT = '2026-01-01T00:00:00.000Z';

function run(key: string, extra: Partial<RunEntity> = {}): Partial<RunEntity> {
  return {
    key,
    status: 'running',
    currentStep: 'implement',
    runtime: 'claude',
    codeHost: '',
    createdAt: AT,
    updatedAt: AT,
    stepStartedAt: AT,
    ...extra,
  };
}

/** A finished visit row of a step, as the visit end stores it. */
function visitRow(runId: number, step: string, status: string): Partial<StepStatEntity> {
  return { runId, step, attempt: 1, startedAt: AT, finishedAt: AT, durationMs: 1, status };
}

async function database() {
  const db = await repositoryDatabase();
  const data = db.app.get(DataSource);
  return { db, data };
}

/** The stored rows of a run as step, status and whether each is a visit, oldest first. */
async function rowsOf(data: DataSource, runId: number) {
  return data.query<{ step: string; status: string; finished: boolean }[]>(
    'SELECT step, status, finished_at IS NOT NULL AS finished FROM step_stats WHERE run_id = $1 ORDER BY id',
    [runId],
  );
}

/** The unfinished rows of a run, each step's word. */
async function openOf(data: DataSource, runId: number): Promise<Record<string, string>> {
  const rows = (await rowsOf(data, runId)).filter((row) => !row.finished);
  return Object.fromEntries(rows.map((row) => [row.step, row.status]));
}

describe('step status writer', () => {
  it('writes an unfinished row once: a repeat changes nothing and a preparing or running word waits for the run', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-open') as RunEntity);
      await data.transaction(async (manager) => {
        expect(await setOpenStatus(manager, saved.id, 'implement', 'running')).toBe(true);
        expect(await setOpenStatus(manager, saved.id, 'implement', 'running')).toBe(false);
        expect(await setOpenStatus(manager, saved.id, 'checks', 'running')).toBe(false);
      });
      expect(await rowsOf(data, saved.id)).toEqual([{ step: 'implement', status: 'running', finished: false }]);
    } finally {
      await db.close();
    }
  });

  it('stores a visit over the unfinished row of its step, leaving one finished row', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-end') as RunEntity);
      await data.transaction(async (manager) => {
        await setOpenStatus(manager, saved.id, 'implement', 'running');
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'implement', 'done'));
      });
      expect(await rowsOf(data, saved.id)).toEqual([{ step: 'implement', status: 'done', finished: true }]);
    } finally {
      await db.close();
    }
  });

  it('settles a left running row to the word of its newest visit, failed without one, and removes a preparing row with none', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-settle') as RunEntity);
      await data.transaction(async (manager) => {
        const runs = manager.getRepository(RunEntity);
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'plan', 'returned'));
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'research', 'waiting'));
        // A preparing or running word is written only while the run is at its step, so the run moves to each one.
        for (const [step, status] of [
          ['plan', 'running'],
          ['research', 'running'],
          ['commit', 'running'],
          ['checks', 'preparing'],
        ] as const) {
          await runs.update(saved.id, { currentStep: step });
          expect(await setOpenStatus(manager, saved.id, step, status)).toBe(true);
        }
        await settleOpen(manager, saved.id);
      });
      const rows = await rowsOf(data, saved.id);
      expect(rows.filter((row) => row.finished).map((row) => row.status)).toEqual(['returned', 'waiting']);
      expect(rows.filter((row) => !row.finished)).toEqual([
        { step: 'plan', status: 'returned', finished: false },
        { step: 'research', status: 'waiting', finished: false },
        { step: 'commit', status: 'failed', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('gives each step of a run its word when the run stops, and no row stays preparing or running, a late word included', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-stop') as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'requirements', 'done'));
        await setOpenStatus(manager, saved.id, 'implement', 'running');
        const facts: StatusFacts = { status: 'running', currentStep: 'implement', activeAttempt: 'a' };
        await manager.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
        await followRun(manager, facts, { ...saved, status: 'stopped' });
        // A late running write for the step the run left changes nothing.
        expect(await setOpenStatus(manager, saved.id, 'implement', 'running')).toBe(false);
      });
      const rows = await rowsOf(data, saved.id);
      expect(rows.filter((row) => !row.finished)).toEqual([{ step: 'implement', status: 'stopped', finished: false }]);
      expect(rows.some((row) => row.status === 'preparing' || row.status === 'running')).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('marks a passed step done, unless its newest row says returned, skipped or done', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-pass', { currentStep: 'checks' }) as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'plan', 'returned'));
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'research', 'waiting'));
        await followRun(
          manager,
          { status: 'running', currentStep: 'research', activeAttempt: null },
          {
            ...saved,
            currentStep: 'checks',
            status: 'running',
          },
        );
      });
      const rows = await rowsOf(data, saved.id);
      // From research up to checks the run passed six steps. Research's waiting visit reads done; plan, with a returned visit, has no row.
      expect(rows.filter((row) => !row.finished)).toEqual([
        { step: 'research', status: 'done', finished: false },
        { step: 'plan-improve', status: 'done', finished: false },
        { step: 'branch', status: 'done', finished: false },
        { step: 'implement', status: 'done', finished: false },
        { step: 'implement-improve', status: 'done', finished: false },
        { step: 'checks', status: 'running', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('marks a step a backward move left done when its visit failed, and keeps a returned one', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-back', { currentStep: 'implement' }) as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'checks', 'failed'));
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'plan', 'returned'));
        await followRun(
          manager,
          { status: 'running', currentStep: 'checks', activeAttempt: null },
          { ...saved, currentStep: 'implement', status: 'running' },
        );
      });
      const rows = await rowsOf(data, saved.id);
      expect(rows.filter((row) => !row.finished)).toEqual([
        { step: 'checks', status: 'done', finished: false },
        { step: 'implement', status: 'running', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('writes a done row for the done step once the run is done, and none while it is not', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-finish', { currentStep: 'checks' }) as RunEntity);
      await data.transaction(async (manager) => {
        await followRun(
          manager,
          { status: 'running', currentStep: 'checks', activeAttempt: null },
          { ...saved, currentStep: 'done', status: 'running' },
        );
      });
      expect((await rowsOf(data, saved.id)).some((row) => row.step === 'done')).toBe(false);
      await data.transaction(async (manager) => {
        await followRun(
          manager,
          { status: 'running', currentStep: 'done', activeAttempt: null },
          { ...saved, currentStep: 'done', status: 'done' },
        );
      });
      expect((await rowsOf(data, saved.id)).filter((row) => row.step === 'done')).toEqual([
        { step: 'done', status: 'done', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('leaves the row alone when a write changes no status, step or attempt', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-same') as RunEntity);
      await data.transaction(async (manager) => {
        await setOpenStatus(manager, saved.id, 'implement', 'running');
        const facts: StatusFacts = { status: 'running', currentStep: 'implement', activeAttempt: null };
        expect(await followRun(manager, facts, { ...saved, ...facts })).toEqual([]);
      });
      expect(await rowsOf(data, saved.id)).toEqual([{ step: 'implement', status: 'running', finished: false }]);
    } finally {
      await db.close();
    }
  });

  it('follows a run from claim through a return, a forward move, a Stop, a late running write and done', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-scenario', { currentStep: 'checks' }) as RunEntity);
      await data.transaction(async (manager) => {
        await setOpenStatus(manager, saved.id, 'checks', 'running');
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'checks', 'returned'));
        await followRun(manager, null, { ...saved, currentStep: 'implement', status: 'running' });
        await manager.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
        await followRun(
          manager,
          { status: 'running', currentStep: 'implement', activeAttempt: 'x' },
          {
            ...saved,
            currentStep: 'implement',
            status: 'stopped',
          },
        );
        // A late running write after the Stop changes nothing.
        expect(await setOpenStatus(manager, saved.id, 'implement', 'running')).toBe(false);
        await manager.getRepository(RunEntity).update(saved.id, { status: 'done', currentStep: 'done' });
        await followRun(
          manager,
          { status: 'stopped', currentStep: 'implement', activeAttempt: 'x' },
          {
            ...saved,
            currentStep: 'done',
            status: 'done',
          },
        );
      });
      const rows = await rowsOf(data, saved.id);
      expect(rows.some((row) => !row.finished && ['preparing', 'running'].includes(row.status))).toBe(false);
      expect(rows.filter((row) => row.step === 'implement' && !row.finished)).toEqual([
        { step: 'implement', status: 'done', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('sets again on listed steps, removes unfinished rows of listed steps, and sets a ruled-out reviewer to done', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-rebase') as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(
          manager.getRepository(StepStatEntity),
          visitRow(saved.id, 'code-review-code', 'returned'),
        );
        expect(await setAgain(manager, saved.id, ['plan', 'research'])).toEqual(['plan', 'research']);
        expect(await removeOpen(manager, saved.id, ['plan'])).toEqual(['plan']);
        expect(await removeOpen(manager, saved.id)).toEqual(['research']);
      });
      await new StepStatuses(data).ruledOut(saved, ['code-review-code']);
      const latest = await latestStatuses(data.manager, [saved.id]);
      expect(latest.get(saved.id)?.get('code-review-code')).toBe('done');
    } finally {
      await db.close();
    }
  });

  it('keeps a reviewer status and an again row across the step moves', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-kept', { currentStep: 'code-review' }) as RunEntity);
      await data.transaction(async (manager) => {
        const stepStats = manager.getRepository(StepStatEntity);
        await storeFinishedVisit(stepStats, visitRow(saved.id, 'code-review-code', 'returned'));
        await storeFinishedVisit(stepStats, visitRow(saved.id, 'code-review-behavior', 'failed'));
        await storeFinishedVisit(stepStats, visitRow(saved.id, 'code-review-requirements', 'waiting'));
        await setAgain(manager, saved.id, ['plan']);
        await followRun(
          manager,
          { status: 'running', currentStep: 'code-review', activeAttempt: null },
          { ...saved, currentStep: 'implement', status: 'running' },
        );
        await followRun(
          manager,
          { status: 'running', currentStep: 'implement', activeAttempt: null },
          { ...saved, currentStep: 'checks', status: 'running' },
        );
      });
      const latest = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(latest).toEqual(
        new Map([
          ['code-review-code', 'returned'],
          ['code-review-behavior', 'failed'],
          ['code-review-requirements', 'waiting'],
          ['plan', 'again'],
          ['implement', 'done'],
          ['implement-improve', 'done'],
          ['checks', 'running'],
        ]),
      );
    } finally {
      await db.close();
    }
  });

  it('keeps an again row a forward move passes over, and removes a step ahead with no visit when the run moves back', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-passed', { currentStep: 'research' }) as RunEntity);
      await data.transaction(async (manager) => {
        await setAgain(manager, saved.id, ['plan']);
        await followRun(
          manager,
          { status: 'running', currentStep: 'research', activeAttempt: null },
          { ...saved, currentStep: 'checks', status: 'running' },
        );
      });
      const passed = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(passed?.get('plan')).toBe('again');
      expect(passed?.get('research')).toBe('done');
      expect(passed?.get('branch')).toBe('done');
      await data.transaction(async (manager) => {
        // A run waits at implement with no visit, then moves back to plan: implement is ahead of the new step, has no visit
        // and reads not started, so its row goes.
        await setOpenStatus(manager, saved.id, 'implement', 'waiting');
        await followRun(
          manager,
          { status: 'waiting', currentStep: 'implement', activeAttempt: null },
          { ...saved, currentStep: 'plan', status: 'running' },
        );
      });
      const backward = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(backward?.has('implement')).toBe(false);
      expect(backward?.get('plan')).toBe('running');
    } finally {
      await db.close();
    }
  });

  it('keeps a passed-over again step again on a forward move, and writes done only for the steps a left step passes', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-again-pass', { currentStep: 'requirements' }) as RunEntity);
      await data.transaction(async (manager) => {
        await setAgain(manager, saved.id, ['prepare']);
        await followRun(
          manager,
          { status: 'running', currentStep: 'requirements', activeAttempt: null },
          { ...saved, currentStep: 'research', status: 'running' },
        );
      });
      const passed = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(passed?.get('prepare')).toBe('again');
      expect(passed?.get('requirements')).toBe('done');
      expect(passed?.get('research')).toBe('running');
    } finally {
      await db.close();
    }
  });

  it('removes the again rows when the run ends, and keeps its done and skipped rows and every visit', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-ends', { currentStep: 'requirements' }) as RunEntity);
      await storeFinishedVisit(data.getRepository(StepStatEntity), visitRow(saved.id, 'prepare', 'done'));
      await data.transaction(async (manager) => {
        await setAgain(manager, saved.id, ['prepare']);
        await followRun(
          manager,
          { status: 'running', currentStep: 'requirements', activeAttempt: null },
          { ...saved, currentStep: 'research', status: 'running' },
        );
        await setOpenStatus(manager, saved.id, 'implement', 'skipped');
      });
      expect(await openOf(data, saved.id)).toEqual({
        requirements: 'done',
        prepare: 'again',
        research: 'running',
        implement: 'skipped',
      });
      await data.transaction(async (manager) => {
        await followRun(
          manager,
          { status: 'running', currentStep: 'research', activeAttempt: null },
          { ...saved, currentStep: 'research', status: 'done' },
        );
      });
      expect(await openOf(data, saved.id)).toEqual({ requirements: 'done', research: 'done', implement: 'skipped' });
      expect((await rowsOf(data, saved.id)).filter((row) => row.finished)).toEqual([
        { step: 'prepare', status: 'done', finished: true },
      ]);
    } finally {
      await db.close();
    }
  });

  it('keeps the again rows of a run that fails', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-failed', { currentStep: 'research' }) as RunEntity);
      await storeFinishedVisit(data.getRepository(StepStatEntity), visitRow(saved.id, 'plan', 'done'));
      await data.transaction(async (manager) => {
        await setAgain(manager, saved.id, ['plan']);
        await followRun(
          manager,
          { status: 'running', currentStep: 'research', activeAttempt: null },
          { ...saved, currentStep: 'research', status: 'failed' },
        );
      });
      expect(await openOf(data, saved.id)).toEqual({ plan: 'again', research: 'failed' });
    } finally {
      await db.close();
    }
  });

  it('removes the unfinished rows of a claim released as waiting or failed with no visit when the run moves back', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-claim-back', { currentStep: 'checks' }) as RunEntity);
      await data.transaction(async (manager) => {
        await setOpenStatus(manager, saved.id, 'checks', 'waiting');
        await manager.getRepository(RunEntity).update(saved.id, { currentStep: 'commit' });
        await setOpenStatus(manager, saved.id, 'commit', 'failed');
        await followRun(
          manager,
          { status: 'running', currentStep: 'commit', activeAttempt: null },
          { ...saved, currentStep: 'implement', status: 'running' },
        );
      });
      expect(await rowsOf(data, saved.id)).toEqual([{ step: 'implement', status: 'running', finished: false }]);
    } finally {
      await db.close();
    }
  });

  it('keeps the status of two reviewers written concurrently', async () => {
    const { db, data } = await database();
    try {
      const saved = await data.getRepository(RunEntity).save(run('run-reviewers') as RunEntity);
      await Promise.all([
        data.transaction((manager) =>
          storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'code-review-code', 'returned')),
        ),
        data.transaction((manager) =>
          storeFinishedVisit(
            manager.getRepository(StepStatEntity),
            visitRow(saved.id, 'code-review-behavior', 'failed'),
          ),
        ),
      ]);
      const latest = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(latest).toEqual(
        new Map([
          ['code-review-code', 'returned'],
          ['code-review-behavior', 'failed'],
        ]),
      );
    } finally {
      await db.close();
    }
  });

  it('writes the step row through the repositories: begin, insert, release and change', async () => {
    const { db, data } = await database();
    try {
      const runs = db.app.get(RunRepository);
      const waiting = await runs.openWaiting('R-insert', '/target');
      expect(await rowsOf(data, waiting.id)).toEqual([
        { step: waiting.currentStep, status: 'waiting', finished: false },
      ]);
      // A new run's claim of research writes done for the steps it passes, then research's own row.
      const passed = [
        { step: 'requirements', status: 'done', finished: false },
        { step: 'prepare', status: 'done', finished: false },
      ];
      const started = await runs.begin('R-claim', 'research');
      expect(await rowsOf(data, started.id)).toEqual([
        ...passed,
        { step: 'research', status: 'running', finished: false },
      ]);
      await runs.release(started, { status: 'waiting' });
      expect(await rowsOf(data, started.id)).toEqual([
        ...passed,
        { step: 'research', status: 'waiting', finished: false },
      ]);
      await runs.change('R-claim', (row) => writeRunState(row, { status: 'stopped' }));
      expect(await rowsOf(data, started.id)).toEqual([
        ...passed,
        { step: 'research', status: 'stopped', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('writes the unfinished rows of a claim of an existing run and of a finalize that moves the step', async () => {
    const { db, data } = await database();
    try {
      const runs = db.app.get(RunRepository);
      const visits = db.app.get(VisitRepository);
      const existing = await runs.openWaiting('R-existing-claim', '/target');
      await runs.claim('R-existing-claim', 'research');
      const from = STEPS.indexOf(existing.currentStep as (typeof STEPS)[number]);
      const to = STEPS.indexOf('research');
      const passed = STEPS.slice(from, to).map((step) => ({ step, status: 'done', finished: false }));
      expect(await rowsOf(data, existing.id)).toEqual([
        ...passed,
        { step: 'research', status: 'running', finished: false },
      ]);

      // A new run's claim of research writes the steps it passes as done; the finalize then moves it on to plan.
      const moved = await runs.begin('R-move', 'research');
      const attempt = moved.activeAttempt as string;
      moved.currentStep = 'plan';
      moved.status = 'running';
      await visits.finalize(attempt, moved, { ...repositoryVisit(), step: 'research' });
      const before = STEPS.slice(0, STEPS.indexOf('research')).map((step) => ({
        step,
        status: 'done',
        finished: false,
      }));
      expect(await rowsOf(data, moved.id)).toEqual([
        ...before,
        { step: 'research', status: 'done', finished: true },
        { step: 'plan', status: 'running', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('stores a finished visit over the row of its step, and a repeated end stores nothing twice', async () => {
    const { db, data } = await database();
    try {
      const visits = db.app.get(VisitRepository);
      const started = await db.app.get(RunRepository).begin('R-end', 'code-review');
      const attempt = started.activeAttempt as string;
      started.status = 'done';
      const visit = { ...repositoryVisit(), step: 'code-review' };
      await visits.finalize(attempt, started, visit);
      const afterFirst = await rowsOf(data, started.id);
      // The finished row of the step is the one visit; no unfinished row of the step is left open.
      expect(afterFirst.filter((row) => row.finished)).toEqual([
        { step: 'code-review', status: 'done', finished: true },
      ]);
      expect(afterFirst.filter((row) => !row.finished && row.step === 'code-review')).toEqual([]);
      await visits.finalize(attempt, started, visit);
      expect(await rowsOf(data, started.id)).toEqual(afterFirst);
    } finally {
      await db.close();
    }
  });

  it('tells each changed step once, and a visit word keeps the waiting words of a limit', () => {
    const live = new LiveHub();
    const changed: LiveChange[] = [];
    live.onChanged((change) => changed.push(change));
    tellStatuses(live, 'run-1', ['plan', 'plan', 'research']);
    expect(changed).toEqual([
      { kind: 'status', key: 'run-1', step: 'plan' },
      { kind: 'status', key: 'run-1', step: 'research' },
    ]);
    expect(visitWord('failed')).toBe('failed');
    expect(visitWord('waiting')).toBe('waiting');
    expect(visitWord('returned')).toBe('waiting');
    expect(visitWord('done')).toBe('done');
  });
});

describe('step status door of the code review', () => {
  /** The rows of a run's steps that the live side was told of, in the order they changed. */
  function told(): { live: LiveHub; changed: LiveChange[] } {
    const live = new LiveHub();
    const changed: LiveChange[] = [];
    live.onChanged((change) => changed.push(change));
    return { live, changed };
  }

  it('writes a reviewer row preparing then running, the report on the code-review row, and nothing for another step', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-admit', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await statuses.launched(saved, 'code-review-code');
      await statuses.admit(saved, 'code-review-report');
      await statuses.launched(saved, 'code-review-report');
      await statuses.admit(saved, 'implement');
      await statuses.launched(saved, 'implement');
      expect(await rowsOf(data, saved.id)).toEqual([
        { step: 'code-review-code', status: 'running', finished: false },
        { step: 'code-review', status: 'running', finished: false },
      ]);
    } finally {
      await db.close();
    }
  });

  it('tells a changed row once, and a repeated admission tells nobody', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-tell', { currentStep: 'code-review' }) as RunEntity);
      const { live, changed } = told();
      const statuses = new StepStatuses(data, live);
      await statuses.admit(saved, 'code-review-code');
      await statuses.admit(saved, 'code-review-code');
      expect(changed).toEqual([{ kind: 'status', key: 'run-tell', step: 'code-review-code' }]);
    } finally {
      await db.close();
    }
  });

  it('writes nothing for a reviewer once the run is stopped, and settles the reviewers with no result', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-cut', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await statuses.settleReviewers(saved);
      await statuses.launched(saved, 'code-review-code');
      // The cut reviewer had no visit: its row is removed, and no visit is stored for it.
      expect(await rowsOf(data, saved.id)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('keeps a stopped reviewer with an earlier visit at its word, and a running one with no visit failed', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-earlier', { currentStep: 'code-review' }) as RunEntity);
      await data.transaction(async (manager) => {
        await storeFinishedVisit(manager.getRepository(StepStatEntity), visitRow(saved.id, 'code-review-code', 'done'));
        await setOpenStatus(manager, saved.id, 'code-review-code', 'running');
        await setOpenStatus(manager, saved.id, 'code-review-behavior', 'running');
      });
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await new StepStatuses(data).settleReviewers(saved);
      const latest = (await latestStatuses(data.manager, [saved.id])).get(saved.id);
      expect(latest).toEqual(
        new Map([
          ['code-review-code', 'done'],
          ['code-review-behavior', 'failed'],
        ]),
      );
      expect((await rowsOf(data, saved.id)).some((row) => ['preparing', 'running'].includes(row.status))).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('writes a kept return as returned at the round open, whatever its cut row read', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-kept-return', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await statuses.admit(saved, 'code-review-code');
      await statuses.launched(saved, 'code-review-code');
      await statuses.settleReviewers(saved);
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review-code')).toBe('failed');
      await statuses.openRound(saved, {
        working: false,
        reviewers: [{ step: 'code-review-code', status: 'returned' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.get('code-review-code')).toBe('returned');
    } finally {
      await db.close();
    }
  });

  it('writes the round open: the code-review row waiting and each ok reviewer done, and nothing after a Stop', async () => {
    const { db, data } = await database();
    try {
      const saved = await data
        .getRepository(RunEntity)
        .save(run('run-round', { currentStep: 'code-review' }) as RunEntity);
      const statuses = new StepStatuses(data);
      await storeFinishedVisit(
        data.getRepository(StepStatEntity),
        visitRow(saved.id, 'code-review-requirements', 'done'),
      );
      await statuses.openRound(saved, {
        working: true,
        reviewers: [{ step: 'code-review-requirements', status: 'done' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)).toEqual(
        new Map([
          ['code-review-requirements', 'done'],
          ['code-review', 'waiting'],
        ]),
      );
      await data.getRepository(RunEntity).update(saved.id, { status: 'stopped' });
      await statuses.openRound(saved, {
        working: true,
        reviewers: [{ step: 'code-review-behavior', status: 'done' }],
      });
      expect((await latestStatuses(data.manager, [saved.id])).get(saved.id)?.has('code-review-behavior')).toBe(false);
    } finally {
      await db.close();
    }
  });
  it('settles the reviewers of a dead process recovered by finalize, and a late launch changes nothing', async () => {
    const { db, data } = await database();
    try {
      const runs = db.app.get(RunRepository);
      const visits = db.app.get(VisitRepository);
      const started = await runs.begin('R-dead', 'code-review');
      const attempt = started.activeAttempt as string;
      const statuses = new StepStatuses(data);
      await statuses.admit(started, 'code-review-requirements');
      await statuses.admit(started, 'code-review-code');
      await statuses.launched(started, 'code-review-code');
      await statuses.admit(started, 'code-review-behavior');
      await statuses.launched(started, 'code-review-behavior');
      started.status = 'failed';
      await visits.finalize(attempt, started, { ...repositoryVisit(), step: 'code-review', status: 'failed' });
      await statuses.launched(started, 'code-review-requirements');
      const rows = await rowsOf(data, started.id);
      // The reviewers have no finished row: none of them has a visit. The admitted one with no launch is removed; the
      // launched ones have no visit and read failed.
      expect(rows.filter((row) => row.finished).map((row) => row.step)).toEqual(['code-review']);
      expect(rows.filter((row) => !row.finished && row.step.startsWith('code-review-'))).toEqual([
        { step: 'code-review-code', status: 'failed', finished: false },
        { step: 'code-review-behavior', status: 'failed', finished: false },
      ]);
      expect(rows.some((row) => ['preparing', 'running'].includes(row.status))).toBe(false);
      expect((await runs.findRun('R-dead'))?.status).toBe('failed');
    } finally {
      await db.close();
    }
  });
});
