import { DataSource } from 'typeorm';
import { MilestoneEntity } from '../../backlog/backlog.entities';
import { RunEntity } from '../../entities';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { onOperationEnd } from '../../../core/runtime/operation';
import { KEPT_MEDIANS_OPERATION } from '../../database/query-budget';
import { addOutcomeChange, takeBackOutcome } from '../run-outcome';
import { FigureReads } from '../figure-reads';
import { UnitReads } from './unit-reads';
import { moveSettledCount } from './settled-counts';

type Db = Awaited<ReturnType<typeof repositoryDatabase>>;

const MERGED = JSON.stringify({ merged: { repo: { sha: 'abc', by: 'ada', at: '2026-11-10T09:00:00.000Z' } } });
const CLOSED = JSON.stringify({ closed: { repo: 'r', by: null, at: '2026-11-10T09:00:00.000Z' } });
const OPEN = {
  status: 'running',
  state: 'working',
  mergeOutcome: null,
  doneAt: null,
  endedAt: null,
  requirementsMet: null,
  requirementsTotal: null,
};
const PLANNED_REASON = JSON.stringify({ code: 'not-started' });

let counter = 0;

/** A run row done at 04:00 on the 10th that merged, with `extra` set over it. */
async function save(db: Db, extra: Partial<RunEntity> = {}): Promise<RunEntity> {
  counter += 1;
  const source = db.app.get(DataSource);
  const saved = await source.getRepository(RunEntity).save({
    key: `u-${counter}`,
    title: '',
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-10T04:00:00.000Z',
    doneAt: '2026-11-10T04:00:00.000Z',
    state: 'done',
    mergeOutcome: MERGED,
    activeMs: 1000,
    ...extra,
  } as Partial<RunEntity>);
  // A task the writers store is counted as they count it.
  await moveSettledCount(source.manager, null, saved);
  return saved;
}

async function withDb(body: (db: Db, reads: UnitReads) => Promise<void>): Promise<void> {
  const db = await repositoryDatabase();
  try {
    await body(db, db.app.get(UnitReads));
  } finally {
    await db.close();
  }
}

describe('UnitReads', () => {
  it('keeps a read to the milestones and the backlogs named, and finds where a run counts by its key', () =>
    withDb(async (db, reads) => {
      const manager = db.app.get(DataSource).manager;
      const [{ id: backlogId }] = await manager.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('b', 'ada', '[]', 'green', false, '2026-11-01T00:00:00.000Z') RETURNING id`,
      );
      const milestone = (number: number) =>
        manager.save(MilestoneEntity, {
          backlogId,
          number,
          title: `M${number}`,
          goal: '',
          status: 'accepted',
          queuedAfterId: null,
          createdAt: '2026-11-01T00:00:00.000Z',
        });
      const [first, second] = [await milestone(1), await milestone(2)];
      const inFirst = await save(db, { backlogId, milestoneId: first.id, taskStatus: 'merged' });
      const part = await save(db, { parentRunId: inFirst.id });
      await save(db, { backlogId, milestoneId: second.id, taskStatus: 'merged' });
      await save(db, { backlogId, taskStatus: 'skipped' });

      const whole = await reads.of({ settled: true, shapeOf: [first.id, second.id] });
      const scoped = await reads.of({ settled: true, scope: { milestoneIds: [first.id], backlogIds: [] } });

      // The shape each milestone is asked for is found by the index on the milestone.
      expect(whole.shapes).toEqual(
        new Map([
          [first.id, { epics: 1, subtasks: 1 }],
          [second.id, { epics: 0, subtasks: 0 }],
        ]),
      );
      expect(scoped.settled.map(({ milestoneId }) => milestoneId)).toEqual([first.id]);
      // The tasks of no milestone are named by their backlog.
      const orphans = await reads.of({ settled: true, scope: { milestoneIds: [], backlogIds: [backlogId] } });
      expect(orphans.settled).toEqual(whole.settled.filter(({ milestoneId }) => milestoneId === null));
      // A subtask counts where its top-level run does.
      expect(await reads.scopesOf([part.key, inFirst.key])).toEqual([{ milestoneId: first.id, backlogId }]);
      expect(await reads.scopesOf(['gone'])).toEqual([]);
    }));

  it('counts the settled tasks outside an active milestone by backlog, milestone and status', () =>
    withDb(async (db, reads) => {
      const manager = db.app.get(DataSource).manager;
      const [{ id: backlogId }] = await manager.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('b', 'ada', '[]', 'green', false, '2026-11-01T00:00:00.000Z') RETURNING id`,
      );
      const open = await manager.save(MilestoneEntity, {
        backlogId,
        number: 2,
        title: 'M2',
        goal: '',
        status: 'active',
        queuedAfterId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      const accepted = await manager.save(MilestoneEntity, {
        backlogId,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'accepted',
        queuedAfterId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      const task = { backlogId, taskStatus: 'merged' } as const;
      await save(db, {
        ...task,
        milestoneId: accepted.id,
        createdAt: '2026-11-03T00:00:00.000Z',
        doneAt: '2026-11-04T00:00:00.000Z',
      });
      await save(db, {
        ...task,
        milestoneId: accepted.id,
        createdAt: '2026-11-02T00:00:00.000Z',
        doneAt: '2026-11-06T00:00:00.000Z',
      });
      await save(db, {
        backlogId,
        taskStatus: 'skipped',
        milestoneId: accepted.id,
        state: 'waiting',
        stateReason: PLANNED_REASON,
        mergeOutcome: null,
        doneAt: null,
      });
      await save(db, { ...task, milestoneId: null });
      await save(db, { ...task, milestoneId: open.id });

      const { settled } = await reads.of({ settled: true });

      expect(settled).toEqual(
        expect.arrayContaining([
          {
            backlogId,
            milestoneId: accepted.id,
            status: 'merged',
            count: 2,
            startedAt: '2026-11-02T00:00:00.000Z',
            mergedAt: '2026-11-06T00:00:00.000Z',
          },
          { backlogId, milestoneId: accepted.id, status: 'skipped', count: 1, startedAt: null, mergedAt: null },
          {
            backlogId,
            milestoneId: null,
            status: 'merged',
            count: 1,
            startedAt: '2026-11-10T00:00:00.000Z',
            mergedAt: '2026-11-10T04:00:00.000Z',
          },
        ]),
      );
      expect(settled).toHaveLength(3);
    }));

  it('gives the returns of the runs asked for by key, their subtasks included, in the one statement', () =>
    withDb(async (db, reads) => {
      const epic = await save(db, { key: 'epic', returns: 1, subtasksReturns: 2 });
      await save(db, { key: 'other', returns: 5 });

      const { sentBack } = await reads.of({ returnsOf: [epic.key, 'missing'] });

      expect(sentBack).toEqual(new Map([['epic', 3]]));
    }));
});

/** A run saved as the writers store it, then counted as its outcome change counts it. */
async function endedRun(db: Db, extra: Partial<RunEntity> = {}): Promise<RunEntity> {
  const run = await save(db, extra);
  await db.app.get(DataSource).transaction((manager) => addOutcomeChange(manager, run.id, OPEN));
  return run;
}

describe('the kept medians', () => {
  it('leave out a time of 0 from the median time', () =>
    withDb(async (db) => {
      const totals = async () => (await db.app.get(FigureReads).totals(['all']))[0];
      await endedRun(db, { activeMs: 1000, returns: 1 });
      await endedRun(db, { activeMs: 0, returns: 0 });

      expect(await totals()).toMatchObject({ taskMedianMs: 1000, firstTry: 1 });
    }));

  it('round a median of two half up, to the whole cent and the whole millisecond', () =>
    withDb(async (db) => {
      await endedRun(db, { activeMs: 1, spentUsd: 0.01 });
      await endedRun(db, { activeMs: 2, spentUsd: 0.02 });

      expect((await db.app.get(FigureReads).totals(['all']))[0]).toMatchObject({
        taskMedianCents: 2,
        taskMedianMs: 2,
      });
    }));

  it('leave out a planned run and a run that did not merge', () =>
    withDb(async (db) => {
      // The left-out values are larger than the merged run's, so a median that took them in would show.
      const planned = await endedRun(db, {
        state: 'waiting',
        stateReason: PLANNED_REASON,
        mergeOutcome: null,
        activeMs: 9000,
        spentUsd: 9,
      });
      await endedRun(db, { parentRunId: planned.id, activeMs: 9000, spentUsd: 9 });
      await endedRun(db, { mergeOutcome: CLOSED, activeMs: 9000, spentUsd: 9 });
      // Ending a merged run works the medians out, from the runs that count only.
      await endedRun(db, { activeMs: 2000, spentUsd: 1 });

      expect((await db.app.get(FigureReads).totals(['all']))[0]).toMatchObject({
        taskMedianMs: 2000,
        taskMedianCents: 100,
      });
    }));

  it('count a merged subtask of a run with no done time in the merged totals, and leave it out of the task medians', () =>
    withDb(async (db) => {
      const open = await save(db, { state: 'working', status: 'running', doneAt: null, mergeOutcome: null });
      await endedRun(db, { parentRunId: open.id, activeMs: 1000, returns: 0 });

      expect((await db.app.get(FigureReads).totals(['all']))[0]).toMatchObject({
        merged: 1,
        firstTry: 1,
        taskMedianMs: null,
      });
    }));

  it('leave out a skipped subtask from the tasks inside an epic', () =>
    withDb(async (db) => {
      const epic = await save(db, { spentUsd: 1, subtasksUsd: 15 });
      await endedRun(db, { parentRunId: epic.id, spentUsd: 3, activeMs: 3000 });
      await endedRun(db, { parentRunId: epic.id, spentUsd: 5, activeMs: 4000 });
      await endedRun(db, { parentRunId: epic.id, spentUsd: 7, mergeOutcome: null });
      await db.app.get(DataSource).transaction((manager) => addOutcomeChange(manager, epic.id, OPEN));

      expect((await db.app.get(FigureReads).totals(['all']))[0]).toMatchObject({
        epicMedianTasks: 2,
        epicMedianCents: 1600,
      });
    }));

  it('are worked out when a run ends merged, and again when a merge is taken back', () =>
    withDb(async (db) => {
      const data = db.app.get(DataSource);
      const totals = () => db.app.get(FigureReads).totals(['all']);
      const ended = (extra: Partial<RunEntity>) => endedRun(db, extra);

      const first = await ended({ activeMs: 1000, spentUsd: 1 });
      await ended({ activeMs: 3000, spentUsd: 3 });
      const epic = await save(db, { activeMs: 0, spentUsd: 4, subtasksUsd: 6 });
      await save(db, { parentRunId: epic.id, activeMs: 5000, spentUsd: 2 });
      await data.transaction((manager) => addOutcomeChange(manager, epic.id, OPEN));

      // The two tasks and the subtask: an epic with a subtask is no task itself.
      expect((await totals())[0]).toMatchObject({
        taskMedianMs: 3000,
        epicMedianMs: 4 * 3_600_000,
        taskMedianCents: 200,
        epicMedianCents: 1000,
        epicMedianTasks: 1,
      });

      await data.transaction((manager) => takeBackOutcome(manager, first.id));
      expect((await totals())[0]).toMatchObject({ taskMedianMs: 4000, taskMedianCents: 250 });
    }));

  it('are worked out again only for a run counted: not for a run that reaches done before its merge', () =>
    withDb(async (db) => {
      const data = db.app.get(DataSource);
      const worked: string[] = [];
      const stop = onOperationEnd((report) => worked.push(report.name));
      const ended = (id: number, before: Parameters<typeof addOutcomeChange>[2]) =>
        data.transaction((manager) => addOutcomeChange(manager, id, before));
      try {
        const task = await save(db, { mergeOutcome: CLOSED });
        await ended(task.id, OPEN);
        const epic = await save(db, { mergeOutcome: CLOSED });
        await save(db, { parentRunId: epic.id });
        await ended(epic.id, OPEN);
        expect(worked).not.toContain(KEPT_MEDIANS_OPERATION);

        const merged = await save(db);
        await ended(merged.id, OPEN);
        expect(worked.filter((name) => name === KEPT_MEDIANS_OPERATION)).toHaveLength(1);

        // The done time of a run that is counted moves what its subtasks and its time are counted by.
        await ended(merged.id, { ...OPEN, state: 'done', mergeOutcome: MERGED, doneAt: '2026-11-09T04:00:00.000Z' });
        expect(worked.filter((name) => name === KEPT_MEDIANS_OPERATION)).toHaveLength(2);
      } finally {
        stop();
      }
    }));
});

describe('the kept figures of a merged run', () => {
  it('follow the spend and the active time it gets after its merge', () =>
    withDb(async (db) => {
      const data = db.app.get(DataSource);
      const totals = async () => (await db.app.get(FigureReads).totals(['all']))[0];
      const merged = await save(db, { activeMs: 0, spentUsd: 0 });
      await data.transaction((manager) => addOutcomeChange(manager, merged.id, OPEN));
      expect(await totals()).toMatchObject({ mergedTaskUsd: 0, taskMedianMs: null });

      await data.query('UPDATE runs SET spent_usd = 2, active_ms = 3000 WHERE id = $1', [merged.id]);
      await data.transaction((manager) => addOutcomeChange(manager, merged.id, { spentUsd: 0, activeMs: 0 }));

      expect(await totals()).toMatchObject({ mergedTaskUsd: 2, taskMedianMs: 3000, taskMedianCents: 200 });
    }));
});

describe('the kept figures of a milestone', () => {
  it('are kept in its totals, and follow a merge and its take-back', () =>
    withDb(async (db) => {
      const manager = db.app.get(DataSource).manager;
      const [{ id: backlogId }] = await manager.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('b', 'ada', '[]', 'green', false, '2026-11-01T00:00:00.000Z') RETURNING id`,
      );
      const { id: milestoneId } = await manager.save(MilestoneEntity, {
        backlogId,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'accepted',
        queuedAfterId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      const kept = async () => (await db.app.get(FigureReads).totals([`milestone:${milestoneId}`]))[0];
      const ended = (id: number) => manager.transaction((inner) => addOutcomeChange(inner, id, OPEN));
      const epic = await save(db, { backlogId, milestoneId, spentUsd: 1, subtasksUsd: 5 });
      const parts = [
        await save(db, { parentRunId: epic.id, spentUsd: 2, activeMs: 3000 }),
        await save(db, { parentRunId: epic.id, spentUsd: 3, activeMs: 0 }),
      ];
      for (const part of parts) await ended(part.id);
      await ended(epic.id);

      expect(await kept()).toMatchObject({
        epicsMerged: 1,
        epicTasks: 2,
        epicMicro: 6_000_000,
        epicMs: 4 * 3_600_000,
        epicTimed: 1,
        subtaskCount: 2,
        subtaskMicro: 5_000_000,
        subtaskMs: 3000,
        subtaskTimed: 1,
        shapeEpics: 1,
        shapeSubtasks: 2,
      });

      await manager.transaction((inner) => takeBackOutcome(inner, epic.id));
      expect(await kept()).toMatchObject({ epicMicro: 0, epicTimed: 0, subtaskCount: 0, subtaskMicro: 0 });
    }));
});
