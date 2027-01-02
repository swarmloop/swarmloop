import { DataSource } from 'typeorm';
import { repositoryDatabase, repositoryVisit } from '../repository.spec-helpers';
import { storedState, writeRunState } from '../run-state';
import { VisitRepository } from '../visits/visit.repository';
import { RunEntity } from './run.entity';
import { RunRepository } from './run.repository';

describe('the outcome figures of a run write', () => {
  const DONE_AT = '2026-11-05T10:07:00.000Z';
  const QUARTER = '2026-11-05T10:00:00.000Z';

  async function open() {
    const db = await repositoryDatabase();
    const data = db.app.get(DataSource);
    const runs = db.app.get(RunRepository);
    const save = (key: string, extra: Partial<RunEntity> = {}) =>
      data.getRepository(RunEntity).save({
        key,
        status: 'running',
        currentStep: 'implement',
        runtime: 'claude',
        codeHost: '',
        createdAt: '2026-11-05T00:00:00.000Z',
        updatedAt: '2026-11-05T00:00:00.000Z',
        backlogId: 4,
        milestoneId: 9,
        ...extra,
      });
    const quarters = () =>
      data.query<Record<string, unknown>[]>(
        `SELECT at, merged, closed, failed, first_try, caught_and_fixed, requirements_met, requirements_total
         FROM figure_quarters ORDER BY at`,
      );
    const totals = () =>
      data.query<Record<string, unknown>[]>(
        `SELECT scope, merged, first_try, failed, requirements_met, requirements_total FROM figure_totals ORDER BY scope`,
      );
    return { db, data, runs, save, quarters, totals };
  }

  /** The quarter rows of the run's own time: a visit a finalize stores keeps its own row at its own time. */
  const quartersAt = async (quarters: () => Promise<Record<string, unknown>[]>) =>
    (await quarters()).filter((row) => row.at === QUARTER);

  const merge = { status: 'done', doneAt: DONE_AT, merge: { merged: {} } } as const;

  it('puts a run on the list of runs the checks report pass has not looked at in the write that sets its done_at, once', async () => {
    const { db, data, runs, save } = await open();
    try {
      const copy = (await runs.findById((await save('listed')).id))!;
      const pending = () =>
        data.query<{ run_id: string; created_at: string }[]>('SELECT run_id, created_at FROM checks_pending_runs');
      await runs.release(copy, { status: 'waiting' });
      expect(await pending()).toEqual([]);

      await runs.release(copy, merge);
      const listed = await pending();
      expect(listed.map((row) => Number(row.run_id))).toEqual([copy.id]);

      await runs.release(copy, {
        status: 'done',
        doneAt: DONE_AT,
        merge: { merged: {} },
        requirements: { met: 1, total: 1 },
      });
      expect(await pending()).toEqual(listed);
    } finally {
      await db.close();
    }
  });

  it('puts a part of a backlog run on that list, and a run of no backlog never', async () => {
    const { db, data, runs, save } = await open();
    try {
      const top = await save('top');
      const part = await save('part', { parentRunId: top.id, backlogId: null, milestoneId: null });
      const alone = await save('alone', { backlogId: null, milestoneId: null });
      const standaloneChild = await save('standalone-child', {
        parentRunId: alone.id,
        backlogId: null,
        milestoneId: null,
      });
      for (const run of [part, alone, standaloneChild]) {
        await runs.release((await runs.findById(run.id))!, { status: 'done', doneAt: DONE_AT });
      }
      const listed = await data.query<{ run_id: string }[]>('SELECT run_id FROM checks_pending_runs');
      expect(listed.map((row) => Number(row.run_id))).toEqual([part.id]);
    } finally {
      await db.close();
    }
  });

  it('adds a merged run to its quarter row and to the totals of its scopes once, with its requirements', async () => {
    const { db, data, runs, save, quarters, totals } = await open();
    try {
      const copy = (await runs.findById((await save('top')).id))!;
      await runs.release(copy, { ...merge, requirements: { met: 2, total: 3 } });
      expect(await quarters()).toEqual([
        expect.objectContaining({
          at: QUARTER,
          merged: 1,
          first_try: 1,
          caught_and_fixed: 0,
          requirements_met: 2,
          requirements_total: 3,
        }),
      ]);
      const scopes = ['all', 'backlog:4', 'milestone:9'];
      const merged = await totals();
      expect(merged.map((row) => row.scope)).toEqual(scopes);
      for (const row of merged) {
        expect(row).toMatchObject({ merged: 1, first_try: 1, failed: 0, requirements_met: 2, requirements_total: 3 });
      }
      expect(await data.getRepository(RunEntity).findOneByOrFail({ id: copy.id })).toMatchObject({
        requirementsMet: 2,
        requirementsTotal: 3,
      });
      await runs.release(copy, { ...merge, requirements: { met: 2, total: 3 } });
      expect(await totals()).toEqual(merged);
    } finally {
      await db.close();
    }
  });

  it('counts the returns of a merged run as caught and fixed, and not as a first try', async () => {
    const { db, runs, save, quarters } = await open();
    try {
      const top = await save('top', { returns: 1, subtasksReturns: 1 });
      await runs.release((await runs.findById(top.id))!, merge);
      expect(await quarters()).toEqual([expect.objectContaining({ merged: 1, first_try: 0, caught_and_fixed: 2 })]);
    } finally {
      await db.close();
    }
  });

  it('adds a failed run, and takes it back when the run goes on', async () => {
    const { db, runs, save, quarters, totals } = await open();
    try {
      const copy = (await runs.findById((await save('top')).id))!;
      await runs.release(copy, { status: 'failed' });
      expect(await quarters()).toEqual([expect.objectContaining({ failed: 1, merged: 0 })]);
      expect((await totals()).map((row) => row.failed)).toEqual([1, 1, 1]);
      await runs.release(copy, { status: 'waiting' });
      expect(await quarters()).toEqual([expect.objectContaining({ failed: 0 })]);
      expect((await totals()).map((row) => row.failed)).toEqual([0, 0, 0]);
    } finally {
      await db.close();
    }
  });

  it('adds a merged subtask to the totals of its top-level run and to no quarter row', async () => {
    const { db, runs, save, quarters, totals } = await open();
    try {
      const top = await save('top');
      const child = await save('child', { parentRunId: top.id, backlogId: null, milestoneId: null });
      await runs.release((await runs.findById(child.id))!, merge);
      expect(await quarters()).toEqual([]);
      expect((await totals()).map((row) => [row.scope, row.merged, row.first_try])).toEqual([
        ['all', 1, 1],
        ['backlog:4', 1, 1],
        ['milestone:9', 1, 1],
      ]);
    } finally {
      await db.close();
    }
  });

  it('adds a failed status written by a change once, and nothing for the same change again', async () => {
    const { db, runs, save, totals } = await open();
    try {
      await save('top');
      await runs.change('top', (run) => {
        run.status = 'failed';
      });
      const failed = await totals();
      expect(failed.map((row) => row.failed)).toEqual([1, 1, 1]);
      await runs.change('top', (run) => {
        run.status = 'failed';
      });
      expect(await totals()).toEqual(failed);
    } finally {
      await db.close();
    }
  });

  it('writes the outcome of a run that has none once: the second write finds the row taken and changes nothing', async () => {
    const { db, data, runs, save, totals } = await open();
    try {
      const first = (await runs.findById((await save('once')).id))!;
      const second = (await runs.findById(first.id))!;
      const sha = (value: string) => ({ merged: { demo: { sha: value, by: null, at: DONE_AT, url: null } } });
      expect(await runs.releaseUnmerged(first, { status: 'done', doneAt: DONE_AT, merge: sha('aaa') })).toBe(true);
      const figures = await totals();
      expect(await runs.releaseUnmerged(second, { status: 'done', doneAt: DONE_AT, merge: sha('bbb') })).toBe(false);
      const stored = await data.getRepository(RunEntity).findOneByOrFail({ id: first.id });
      expect(JSON.parse(stored.mergeOutcome as string)).toEqual(sha('aaa'));
      expect(second.mergeOutcome).toBe(stored.mergeOutcome);
      expect(await totals()).toEqual(figures);
    } finally {
      await db.close();
    }
  });

  it('keeps the requirements of a merged run that has none, once, and adds only them', async () => {
    const { db, runs, save, quarters } = await open();
    try {
      const top = await save('top');
      await runs.release((await runs.findById(top.id))!, merge);
      expect(await runs.mergedWithoutRequirements()).toEqual([top.id]);
      expect(await runs.keepRequirements(top.id, { met: 1, total: 4 })).toBe(true);
      expect(await runs.mergedWithoutRequirements()).toEqual([]);
      expect(await quarters()).toEqual([
        expect.objectContaining({ merged: 1, requirements_met: 1, requirements_total: 4 }),
      ]);
      expect(await runs.keepRequirements(top.id, { met: 3, total: 4 })).toBe(false);
      expect(await quarters()).toEqual([expect.objectContaining({ requirements_met: 1, requirements_total: 4 })]);
    } finally {
      await db.close();
    }
  });

  it('adds a failed run that a step ends through its visit once', async () => {
    const { db, runs, quarters, totals } = await open();
    try {
      const run = await runs.begin('failing', 'implement');
      writeRunState(run, { status: 'failed', at: DONE_AT });
      await db.app.get(VisitRepository).finalize(run.activeAttempt, run, repositoryVisit());
      expect(await quartersAt(quarters)).toEqual([expect.objectContaining({ failed: 1, merged: 0 })]);
      expect(await totals()).toEqual([expect.objectContaining({ scope: 'all', failed: 1 })]);
    } finally {
      await db.close();
    }
  });

  it('adds the first try of a run a step ends as done once, and its merge later adds only the merge', async () => {
    const { db, runs, quarters } = await open();
    try {
      const run = await runs.begin('finishing', 'implement');
      writeRunState(run, { status: 'done', doneAt: DONE_AT, at: DONE_AT });
      await db.app.get(VisitRepository).finalize(run.activeAttempt, run, repositoryVisit());
      expect(await quartersAt(quarters)).toEqual([expect.objectContaining({ merged: 0, first_try: 1 })]);
      await runs.release((await runs.findRun('finishing'))!, merge);
      expect(await quartersAt(quarters)).toEqual([expect.objectContaining({ merged: 1, first_try: 1 })]);
    } finally {
      await db.close();
    }
  });

  it('takes back the failure of a run that a claim takes up again', async () => {
    const { db, runs, quarters, totals } = await open();
    try {
      const run = await runs.begin('retried', 'implement');
      await runs.release(run, { status: 'failed' });
      expect(await quarters()).toEqual([expect.objectContaining({ failed: 1 })]);
      await runs.claim('retried', 'implement');
      expect(await quarters()).toEqual([expect.objectContaining({ failed: 0 })]);
      expect(await totals()).toEqual([expect.objectContaining({ scope: 'all', failed: 0 })]);
    } finally {
      await db.close();
    }
  });

  it('adds nothing for a move between states that neither count', async () => {
    const { db, runs, quarters, totals } = await open();
    try {
      const run = await runs.begin('waiting', 'implement');
      await runs.release(run, { status: 'waiting' });
      expect(await quarters()).toEqual([]);
      expect(await totals()).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('dates a part that waits for its epic planner by the time its wait changed, so a second question is a new stop', async () => {
    const { db, runs } = await open();
    try {
      const part = await runs.begin('part-asks', 'implement');
      await runs.release(part, { status: 'waiting', facts: { asksPlanner: true, epicPlanner: true } });
      expect(storedState(part).reason?.since).toBeTruthy();

      await runs.release(part, { status: 'waiting', facts: { needsAnswers: true, epicPlanner: true } });
      expect(storedState(part).reason).toEqual(
        expect.objectContaining({ code: 'NEEDS_ANSWERS', since: expect.any(String) }),
      );
    } finally {
      await db.close();
    }
  });
});
