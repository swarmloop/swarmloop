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
  it('counts the tasks and the epics merged, an epic with the cost of its tasks and the tasks inside it', () =>
    withDb(async (db, reads) => {
      await save(db, { spentUsd: 2, activeMs: 1000 });
      const epic = await save(db, { spentUsd: 1, subtasksUsd: 15 });
      await save(db, { parentRunId: epic.id, spentUsd: 3, activeMs: 3000 });
      await save(db, { parentRunId: epic.id, spentUsd: 5, activeMs: 4000 });
      await save(db, { parentRunId: epic.id, spentUsd: 7, mergeOutcome: null });

      const { units } = await reads.of(null, { whole: true });

      // The run alone and the two merged subtasks; the skipped subtask is no task.
      expect(units.tasks).toEqual({ count: 3, usd: 10, firstTry: 3, medianCents: 300, medianMs: 3000 });
      // The epic: 1 + 15, two tasks inside it, from its start to its done time.
      expect(units.epics).toEqual({
        count: 1,
        usd: 16,
        medianCents: 1600,
        medianMs: 4 * 3_600_000,
        medianTasks: 2,
      });
    }));

  it('counts a task as first try without a return, and takes no time of 0 into the median', () =>
    withDb(async (db, reads) => {
      await save(db, { returns: 1, activeMs: 1000 });
      const epic = await save(db);
      await save(db, { parentRunId: epic.id, returns: 2, activeMs: 0 });

      const { units } = await reads.of(null, { whole: true });

      expect(units.tasks).toMatchObject({ count: 2, firstTry: 0, medianMs: 1000 });
    }));

  it('rounds a median of two to a whole number as the statistics do, and gives null for none', () =>
    withDb(async (db, reads) => {
      expect((await reads.of(null, { whole: true })).units.tasks).toMatchObject({
        count: 0,
        medianCents: null,
        medianMs: null,
      });
      await save(db, { spentUsd: 0.01, activeMs: 1 });
      await save(db, { spentUsd: 0.02, activeMs: 2 });

      expect((await reads.of(null, { whole: true })).units.tasks).toMatchObject({ medianCents: 2, medianMs: 2 });
    }));

  it('leaves out a planned run, a run that did not merge and the subtasks of a run with no done time', () =>
    withDb(async (db, reads) => {
      await save(db, { state: 'waiting', stateReason: PLANNED_REASON, mergeOutcome: null });
      await save(db, { mergeOutcome: CLOSED });
      const open = await save(db, { state: 'working', status: 'running', doneAt: null, mergeOutcome: null });
      await save(db, { parentRunId: open.id });

      const { units } = await reads.of(null, { whole: true });

      expect(units.tasks.count).toBe(0);
      expect(units.epics.count).toBe(0);
    }));

  it('counts the top-level runs done in the range and their subtasks, whenever they were created', () =>
    withDb(async (db, reads) => {
      const inside = await save(db, { doneAt: '2026-11-05T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z' });
      await save(db, { parentRunId: inside.id, doneAt: null, createdAt: '2026-10-02T00:00:00.000Z' });
      await save(db, { doneAt: '2026-10-05T00:00:00.000Z' });

      expect((await reads.of('2026-11-01T00:00:00.000Z', { whole: true })).units.tasks.count).toBe(1);
      expect((await reads.of('2026-11-01T00:00:00.000Z', { whole: true })).units.epics.count).toBe(1);
      expect((await reads.of(null, { whole: true })).units.tasks.count).toBe(2);
    }));

  it('adds up each milestone, the shape of its runs in the range and what they spent', () =>
    withDb(async (db, reads) => {
      const manager = db.app.get(DataSource).manager;
      const [{ id: backlogId }] = await manager.query<{ id: number }[]>(
        `INSERT INTO backlogs (name, owner, repositories, merge_mode, paused, created_at)
         VALUES ('b', 'ada', '[]', 'green', false, '2026-11-01T00:00:00.000Z') RETURNING id`,
      );
      const milestone = await manager.save(MilestoneEntity, {
        backlogId,
        number: 1,
        title: 'M1',
        goal: '',
        status: 'active',
        queuedAfterId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      const milestoneId = milestone.id;
      const epic = await save(db, { milestoneId, spentUsd: 1, subtasksUsd: 5 });
      await save(db, { parentRunId: epic.id, milestoneId, spentUsd: 2, activeMs: 3000 });
      await save(db, { parentRunId: epic.id, milestoneId, spentUsd: 3, activeMs: 0 });
      await save(db, { milestoneId, spentUsd: 4 });
      await save(db, { spentUsd: 9 });

      const since = '2026-11-01T00:00:00.000Z';
      const [figures] = (await reads.of(since)).milestones;

      expect(figures).toEqual({
        milestoneId,
        epics: { count: 1, micro: 6_000_000, ms: 4 * 3_600_000, timed: 1, inside: 2 },
        subtasks: { count: 2, micro: 5_000_000, ms: 3000, timed: 1, inside: 0 },
        shape: { epics: 1, subtasks: 2 },
      });
      // The epic's own spend and its subtasks', done in the range, and the lone task; no run of no milestone.
      expect(await reads.spentIn(since)).toEqual(new Map([[milestoneId, 10]]));
      // A range that starts after it all ended counts nothing but what is created later.
      expect(await reads.spentIn('2026-11-11T00:00:00.000Z')).toEqual(new Map());
    }));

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

      const whole = await reads.of(null, { settled: true, shapeOf: [first.id, second.id] });
      const scoped = await reads.of(null, { settled: true, scope: { milestoneIds: [first.id], backlogIds: [] } });

      // All time's figures of a milestone are kept in its totals; a read of all time works out none, and the shape it
      // is asked for is found by the index on the milestone.
      expect(whole.milestones).toEqual([]);
      expect(whole.shapes).toEqual(
        new Map([
          [first.id, { epics: 1, subtasks: 1 }],
          [second.id, { epics: 0, subtasks: 0 }],
        ]),
      );
      expect(scoped.settled.map(({ milestoneId }) => milestoneId)).toEqual([first.id]);
      // The tasks of no milestone are named by their backlog.
      const orphans = await reads.of(null, { settled: true, scope: { milestoneIds: [], backlogIds: [backlogId] } });
      expect(orphans.settled).toEqual(whole.settled.filter(({ milestoneId }) => milestoneId === null));
      // A subtask counts where its top-level run does.
      expect(await reads.scopesOf([part.key, inFirst.key])).toEqual([{ milestoneId: first.id, backlogId }]);
      expect(await reads.scopesOf(['gone'])).toEqual([]);
    }));

  it('lists a subtask of a run done in the range whenever it was created, and a run created before it that is still open not at all', () =>
    withDb(async (db, reads) => {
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
        status: 'active',
        queuedAfterId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      });
      const epic = await save(db, { milestoneId, spentUsd: 1, subtasksUsd: 2 });
      await save(db, {
        parentRunId: epic.id,
        spentUsd: 2,
        createdAt: '2026-10-01T00:00:00.000Z',
        doneAt: '2026-10-02T00:00:00.000Z',
      });
      await save(db, {
        milestoneId,
        spentUsd: 5,
        state: 'working',
        status: 'running',
        createdAt: '2026-10-01T00:00:00.000Z',
        doneAt: null,
        mergeOutcome: null,
      });
      const since = '2026-11-10T00:00:00.000Z';

      const [figures] = (await reads.of(since)).milestones;

      expect(figures.shape).toEqual({ epics: 1, subtasks: 1 });
      // The epic's spend with its subtask's, which its done time in the range brings in; the open run before the range is out.
      expect(await reads.spentIn(since)).toEqual(new Map([[milestoneId, 3]]));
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

      const { settled } = await reads.of(null, { settled: true });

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

      const { sentBack } = await reads.of(null, { returnsOf: [epic.key, 'missing'] });

      expect(sentBack).toEqual(new Map([['epic', 3]]));
    }));
});

describe('the kept medians', () => {
  it('are worked out when a run ends merged, and again when a merge is taken back', () =>
    withDb(async (db) => {
      const data = db.app.get(DataSource);
      const totals = () => db.app.get(FigureReads).totals(['all']);
      const ended = async (extra: Partial<RunEntity>) => {
        const run = await save(db, extra);
        await data.transaction((manager) => addOutcomeChange(manager, run.id, OPEN));
        return run;
      };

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
  it('are what a read of a range that holds every run counts, and follow a merge and its take-back', () =>
    withDb(async (db, reads) => {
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
      const [counted] = (await reads.of('1970-01-01T00:00:00.000Z')).milestones;
      expect(counted).toEqual({
        milestoneId,
        epics: { count: 1, micro: 6_000_000, ms: 4 * 3_600_000, timed: 1, inside: 2 },
        subtasks: { count: 2, micro: 5_000_000, ms: 3000, timed: 1, inside: 0 },
        shape: { epics: 1, subtasks: 2 },
      });

      await manager.transaction((inner) => takeBackOutcome(inner, epic.id));
      expect(await kept()).toMatchObject({ epicMicro: 0, epicTimed: 0, subtaskCount: 0, subtaskMicro: 0 });
    }));
});
