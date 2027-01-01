import { DataSource } from 'typeorm';
import { backgroundWork } from '../../core/runtime/background-work';
import { LiveHub } from '../../live/live.hub';
import { DocumentRepository } from '../documents/document.repository';
import { readFinalFigures, type FinalFigures } from '../figures/final-figures';
import { FinalFiguresStore } from '../figures/final-figures.store';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunEntity } from '../runs/run.entity';
import { RunRepository } from '../runs/run.repository';
import { RunWaitLog } from './run-wait.log';
import { waitsOfRuns } from './wait-stretches';
import { stateColumns, writeRunState } from '../run-state';
import { measureStatements } from '../../testing/query-count.spec-helpers';

async function setup() {
  const db = await repositoryDatabase();
  const dataSource = db.app.get(DataSource);
  const hub = new LiveHub();
  const log = new RunWaitLog(dataSource, db.clock, db.app.get(FinalFiguresStore), hub);
  const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
  const move = async (status: string, code?: string, extra: object = {}) => {
    const reason = code ? { code, message: code, ...extra } : undefined;
    const { state, stateReason } = stateColumns(run, { status, reason });
    await dataSource.getRepository(RunEntity).update({ key: run.key }, { status, state, stateReason });
    hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
    await backgroundWork.settled();
  };
  const stretches = async () => (await waitsOfRuns(dataSource.manager, [run.id])).get(run.id) ?? [];
  return { db, dataSource, hub, log, run, move, stretches };
}

describe('RunWaitLog', () => {
  it('opens a person stretch at the clock time and closes it when the run works again', async () => {
    const { db, log, move, stretches } = await setup();
    try {
      const opened = db.clock.iso();
      await move('waiting', 'NEEDS_ANSWERS');
      expect(await stretches()).toMatchObject([
        { kind: 'person', code: 'NEEDS_ANSWERS', startedAt: opened, endedAt: null },
      ]);
      db.clock.advance(60_000);
      await move('running');
      expect(await stretches()).toMatchObject([{ kind: 'person', startedAt: opened, endedAt: db.clock.iso() }]);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('records the same wait from the row a change carries, with no read of the run', async () => {
    const { db, dataSource, hub, log, run, stretches } = await setup();
    try {
      const opened = db.clock.iso();
      const reason = { code: 'NEEDS_ANSWERS', message: 'NEEDS_ANSWERS' };
      const { state, stateReason } = stateColumns(run, { status: 'waiting', reason });
      await dataSource.getRepository(RunEntity).update({ key: run.key }, { status: 'waiting', state, stateReason });
      const row = await dataSource.getRepository(RunEntity).findOneByOrFail({ key: run.key });
      const { counted } = await measureStatements(dataSource, async () => {
        hub.changed({ kind: 'run', key: run.key, columns: ['state'], row });
        await backgroundWork.settled();
      });
      expect(await stretches()).toMatchObject([
        { kind: 'person', code: 'NEEDS_ANSWERS', startedAt: opened, endedAt: null },
      ]);
      expect(counted.filter((statement) => /FROM "runs"/.test(statement.text))).toEqual([]);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('opens a held stretch for a run that failed and closes it when the run works again', async () => {
    const { db, log, move, stretches } = await setup();
    try {
      const opened = db.clock.iso();
      await move('failed', 'STEP_FAILED');
      expect(await stretches()).toMatchObject([
        { kind: 'held', code: 'STEP_FAILED', startedAt: opened, endedAt: null },
      ]);
      db.clock.advance(60_000);
      await move('running');
      expect(await stretches()).toMatchObject([{ kind: 'held', startedAt: opened, endedAt: db.clock.iso() }]);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('opens a timed stretch for a wait with a next try and none for a wait for an agent place', async () => {
    const { db, log, move, stretches } = await setup();
    try {
      await move('waiting', 'RUNTIME_LIMIT', { limit: { resumesAt: '2026-01-01T05:00:00.000Z' } });
      expect(await stretches()).toMatchObject([{ kind: 'timed', code: 'RUNTIME_LIMIT', endedAt: null }]);
      db.clock.advance(1000);
      await move('running', 'AGENT_PLACE');
      const rows = await stretches();
      expect(rows).toHaveLength(1);
      expect(rows[0].endedAt).toBe(db.clock.iso());
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('closes a stretch of another code before it opens the next one', async () => {
    const { db, log, move, stretches } = await setup();
    try {
      await move('waiting', 'NEEDS_ANSWERS');
      db.clock.advance(1000);
      await move('waiting', 'HOST_UNAVAILABLE', { retryAt: '2026-01-01T05:00:00.000Z' });
      expect(await stretches()).toMatchObject([
        { kind: 'person', endedAt: db.clock.iso() },
        { kind: 'timed', code: 'HOST_UNAVAILABLE', endedAt: null },
      ]);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('ignores a status change, which carries no run row: it reads no run and writes no stretch', async () => {
    const { db, dataSource, hub, log, move, run, stretches } = await setup();
    try {
      await move('waiting', 'NEEDS_ANSWERS');
      const { counted } = await measureStatements(dataSource, async () => {
        hub.changed({ kind: 'status', key: run.key, step: 'implement' });
        await backgroundWork.settled();
      });
      expect(counted).toEqual([]);
      expect(await stretches()).toHaveLength(1);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('closes the stretch of a run that is done', async () => {
    const { db, log, move, stretches } = await setup();
    try {
      await move('waiting', 'NEEDS_ANSWERS');
      db.clock.advance(1000);
      await move('done');
      expect((await stretches())[0].endedAt).toBe(db.clock.iso());
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('tells a listener the step the run is in, when its visit began and its state, once its wait is recorded', async () => {
    const { db, dataSource, hub, log, run, stretches } = await setup();
    try {
      const heard: { currentStep: string; stepStartedAt: string | null; state: string | null }[] = [];
      db.app.get(FinalFiguresStore).onRunSeen(({ currentStep, stepStartedAt, state }) => {
        heard.push({ currentStep, stepStartedAt, state });
      });
      const { state, stateReason } = stateColumns(run, {
        status: 'waiting',
        reason: { code: 'NEEDS_ANSWERS', message: 'x' },
      });
      const stepStartedAt = '2026-01-01T00:30:00.000Z';
      await dataSource
        .getRepository(RunEntity)
        .update({ key: run.key }, { status: 'waiting', state, stateReason, currentStep: 'implement', stepStartedAt });
      hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
      await backgroundWork.settled();

      expect(heard.at(-1)).toEqual({ currentStep: 'implement', stepStartedAt, state });
      expect(await stretches()).toHaveLength(1);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  describe('final figures', () => {
    const MERGE_REQUEST_URL = 'https://host/web/-/merge_requests/5';
    /** A merge request document: a run's figures worked out after it holds its link, and ones worked out before do not. */
    const putMergeRequest = (db: Awaited<ReturnType<typeof setup>>['db'], run: RunEntity) =>
      db.app
        .get(DocumentRepository)
        .putDocument(run, 'merge_request', `project: web\niid: 5\nurl: ${MERGE_REQUEST_URL}\ndraft: false\n`);

    const storedOf = async (dataSource: DataSource, key: string) => {
      const row = await dataSource.getRepository(RunEntity).findOneByOrFail({ key });
      return row.finalFigures === null ? null : (JSON.parse(row.finalFigures) as FinalFigures);
    };

    it('works them out once, when a run is done, and a later change of the done run works nothing out again', async () => {
      const { db, dataSource, hub, log, move, run, stretches } = await setup();
      try {
        await move('waiting', 'NEEDS_ANSWERS');
        expect(await storedOf(dataSource, run.key)).toBeNull();
        await move('done');
        expect(await storedOf(dataSource, run.key)).toMatchObject({ mergeRequests: [] });
        expect(((await stretches())[0] ?? { endedAt: null }).endedAt).not.toBeNull();

        await putMergeRequest(db, run);
        hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
        await backgroundWork.settled();

        expect(await storedOf(dataSource, run.key)).toMatchObject({ mergeRequests: [] });
        await log.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it('stores nothing while a reader meets the done run before its wait is closed, and stores the figures with the closed wait once the log closes it', async () => {
      const { db, dataSource, hub, log, move, run } = await setup();
      try {
        await move('waiting', 'NEEDS_ANSWERS');
        const { state, stateReason } = stateColumns(run, { status: 'done' });
        await dataSource.getRepository(RunEntity).update({ key: run.key }, { status: 'done', state, stateReason });
        const store = db.app.get(FinalFiguresStore);

        const early = (
          await store.of([await dataSource.getRepository(RunEntity).findOneByOrFail({ key: run.key })])
        ).get(run.key);

        expect(early?.waits.map((wait) => wait.to)).toEqual([null]);
        expect(await storedOf(dataSource, run.key)).toBeNull();

        hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
        await backgroundWork.settled();

        const stored = await dataSource.getRepository(RunEntity).findOneByOrFail({ key: run.key });
        const figures = JSON.parse(stored.finalFigures as string) as FinalFigures;
        expect(figures.waits).toHaveLength(1);
        expect(figures.waits.every((wait) => wait.to !== null)).toBe(true);
        expect((await store.of([stored])).get(run.key)).toEqual(figures);
        await log.onModuleDestroy();
      } finally {
        await db.close();
      }
    });

    it('has none for a run that left done, and works new ones out when it is done again', async () => {
      const { db, dataSource, hub, log, move, run } = await setup();
      try {
        const runs = db.app.get(RunRepository);
        await move('done');
        expect(await storedOf(dataSource, run.key)).toMatchObject({ mergeRequests: [] });

        await runs.change(run.key, (row) => writeRunState(row, { status: 'waiting' }));
        expect(await storedOf(dataSource, run.key)).toBeNull();

        await putMergeRequest(db, run);
        await runs.change(run.key, (row) => writeRunState(row, { status: 'done' }));
        hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
        await backgroundWork.settled();

        expect(await storedOf(dataSource, run.key)).toMatchObject({ mergeRequests: [MERGE_REQUEST_URL] });
        await log.onModuleDestroy();
      } finally {
        await db.close();
      }
    });
  });

  it('writes only its own table and sends no change notice', async () => {
    const { db, hub, log, move, run, dataSource } = await setup();
    try {
      const notices: string[] = [];
      await move('waiting', 'NEEDS_ANSWERS');
      const before = await dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id });
      hub.onChanged((change) => notices.push(change.key));
      hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
      await backgroundWork.settled();
      expect(notices).toEqual([run.key]);
      expect(await dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id })).toEqual(before);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('settles after the write of the change before it', async () => {
    const { db, hub, log, run, dataSource, stretches } = await setup();
    try {
      await dataSource
        .getRepository(RunEntity)
        .update({ key: run.key }, { status: 'waiting', stateReason: '{"code":"NEEDS_ANSWERS","message":"x"}' });
      // The write of the change is held until the spec lets it go, so what the log has written before is not a matter of timing.
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const record = (log as unknown as { record: (...args: unknown[]) => Promise<unknown> }).record.bind(log);
      // The run is done once the first write is in, and the change of that is queued from inside the first change.
      let changed = false;
      jest.spyOn(log as unknown as { record: () => Promise<unknown> }, 'record').mockImplementation(async (...args) => {
        await held;
        const seen = await record(...args);
        if (!changed) {
          changed = true;
          const { state, stateReason } = stateColumns(run, { status: 'done' });
          await dataSource.getRepository(RunEntity).update({ key: run.key }, { status: 'done', state, stateReason });
          hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
        }
        return seen;
      });
      hub.changed({ kind: 'run', key: run.key, columns: ['state'] });
      expect(await stretches()).toEqual([]);
      release();
      await backgroundWork.settled();
      expect(await stretches()).toHaveLength(1);
      expect(await stretches()).toMatchObject([{ kind: 'person', endedAt: expect.any(String) }]);
      expect(
        readFinalFigures(await dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id })),
      ).not.toBeNull();
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });

  it('opens at start the stretch of a run that already waits for a person', async () => {
    const { db, dataSource, run, stretches } = await setup();
    try {
      await dataSource
        .getRepository(RunEntity)
        .update({ key: run.key }, { status: 'waiting', stateReason: '{"code":"NEEDS_ANSWERS","message":"x"}' });
      const fresh = new RunWaitLog(dataSource, db.clock, db.app.get(FinalFiguresStore));
      fresh.onApplicationBootstrap();
      await backgroundWork.settled();
      expect(await stretches()).toMatchObject([{ kind: 'person', code: 'NEEDS_ANSWERS', endedAt: null }]);
    } finally {
      await db.close();
    }
  });

  it("leaves none of a run's stretches when the run is removed", async () => {
    const { db, log, move, run, stretches } = await setup();
    try {
      await move('waiting', 'NEEDS_ANSWERS');
      expect(await stretches()).toHaveLength(1);
      await db.app.get(RunRepository).remove(run);
      expect(await stretches()).toEqual([]);
      await log.onModuleDestroy();
    } finally {
      await db.close();
    }
  });
});
