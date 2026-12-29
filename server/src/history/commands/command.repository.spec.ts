import { DataSource } from 'typeorm';

import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { measureStatements } from '../../testing/query-count.spec-helpers';
import { queryPlan } from '../database/query-plan.spec-helpers';
import { CommandRepository } from './command.repository';
import { CommandEntity, RunEntity } from '../entities';
import { FigureReads } from '../kept-figures/figure-reads';
import { LEGACY_MACHINE } from '../../contract/people/people';
import { repositoryDatabase } from '../repository.spec-helpers';
import { RunRepository } from '../runs/run.repository';

const DAY_MS = 86_400_000;

/** What the kept figures hold of person messages today: its quarter rows by split, and its scopes. */
async function keptMessages(db: Awaited<ReturnType<typeof repositoryDatabase>>, scopes: string[]) {
  const reads = db.app.get(FigureReads);
  const day = db.clock.iso().slice(0, 10);
  const quarters = await reads.quarters({ from: day, to: day, tzOffset: 0, unit: 'day' });
  return {
    quarters: quarters.map(({ backlogId, milestoneId, personMessages }) => [backlogId, milestoneId, personMessages]),
    totals: Object.fromEntries(
      (await reads.totals(scopes)).map(({ scope, personMessages }) => [scope, personMessages]),
    ),
  };
}

/** The statements that read the commands table: other work of the database in the meantime is not the read under test. */
function commandReads(sources: string[]): string[] {
  return sources.filter((sql) => sql.includes('"commands"'));
}

describe('CommandRepository', () => {
  it('lists two commands created in the same millisecond in the order they were stored', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'implement');
      const commands = db.app.get(CommandRepository);
      const now = '2026-11-28T10:00:00.000Z';
      const row = (id: string, key: string): Partial<CommandEntity> => ({
        id,
        runId: run.id,
        scope: null,
        type: 'rebase',
        payload: '{}',
        idempotencyKey: key,
        expectedRevision: null,
        actor: null,
        state: 'accepted',
        result: null,
        createdAt: now,
        updatedAt: now,
      });
      const store = db.app.get(DataSource).getRepository(CommandEntity);
      await store.insert(row('ffffffff-0000-4000-8000-000000000000', 'b-first'));
      await store.insert(row('00000000-0000-4000-8000-000000000000', 'a-second'));

      expect((await commands.listForRun(run.id)).map((command) => command.idempotencyKey)).toEqual([
        'b-first',
        'a-second',
      ]);
    } finally {
      await db.close();
    }
  });

  describe('the queued and the listed commands of many runs', () => {
    async function seeded() {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'implement');
      const other = await runs.begin('run-2', 'implement');
      const idle = await runs.begin('run-3', 'implement');
      const store = db.app.get(DataSource).getRepository(CommandEntity);
      let count = 0;
      const put = (runId: number, state: string) => {
        count += 1;
        const at = `2026-11-28T10:00:0${count}.000Z`;
        return store.insert({
          id: `00000000-0000-4000-8000-00000000000${count}`,
          runId,
          scope: null,
          type: 'rebase',
          payload: '{}',
          idempotencyKey: `key-${count}`,
          expectedRevision: null,
          actor: null,
          state,
          result: null,
          createdAt: at,
          updatedAt: at,
        });
      };
      await put(run.id, 'accepted');
      await put(run.id, 'succeeded');
      await put(other.id, 'executing');
      await put(run.id, 'executing');
      await put(other.id, 'failed');
      return { db, ids: [run.id, other.id, idle.id], run, other };
    }

    it('reads each in one statement and gives what the single reads give for each run', async () => {
      const { db, ids } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        const meter = meterDatabase(db.app.get(DataSource));
        const listed = await meter.measure(() => commands.listForRuns(ids));
        const queued = await meter.measure(() => commands.pendingOf(ids));
        expect([commandReads(listed.sources).length, commandReads(queued.sources).length]).toEqual([1, 1]);
        for (const id of ids) {
          expect(listed.result.get(id)).toEqual(await commands.listForRun(id));
          expect(queued.result.get(id)).toEqual(await commands.pending(id));
        }
        expect([...listed.result.keys()]).toEqual(ids);
        expect(listed.result.get(ids[0])).toHaveLength(3);
        expect(queued.result.get(ids[0])).toHaveLength(2);
        expect(queued.result.get(ids[2])).toEqual([]);
        for (const none of [await commands.listForRuns([]), await commands.pendingOf([])]) expect(none.size).toBe(0);
      } finally {
        await db.close();
      }
    });

    it('reads the queued commands of a run on the run and state index without scanning commands', async () => {
      const { db, run, other } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        const meter = meterDatabase(db.app.get(DataSource));
        const single = await meter.measure(() => commands.pending(run.id));
        const many = await meter.measure(() => commands.pendingOf([run.id, other.id]));
        const [singleSql, manySql] = [commandReads(single.sources)[0], commandReads(many.sources)[0]];
        const plans = [
          await queryPlan(db.app.get(DataSource), singleSql, [run.id, 'accepted', 'executing']),
          await queryPlan(db.app.get(DataSource), manySql, [run.id, other.id, 'accepted', 'executing']),
        ];
        for (const plan of plans) {
          expect(plan.indexes).toContain('IDX_commands_run_state');
          expect(plan.sequentialScans).not.toContain('commands');
        }
      } finally {
        await db.close();
      }
    });
  });

  describe('the open commands and the stops', () => {
    async function seeded() {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      const run = await runs.begin('run-1', 'implement');
      const other = await runs.begin('run-2', 'implement');
      const store = db.app.get(DataSource).getRepository(CommandEntity);
      let count = 0;
      const put = (target: { runId: number } | { scope: string }, type: string, state: string) => {
        count += 1;
        const at = `2026-11-28T10:00:0${count}.000Z`;
        return store.insert({
          id: `00000000-0000-4000-8000-00000000000${count}`,
          runId: 'runId' in target ? target.runId : null,
          scope: 'scope' in target ? target.scope : null,
          type,
          payload: '{}',
          idempotencyKey: `key-${count}`,
          expectedRevision: null,
          actor: null,
          state,
          result: null,
          createdAt: at,
          updatedAt: at,
        });
      };
      await put({ runId: run.id }, 'stop', 'accepted');
      await put({ runId: run.id }, 'rebase', 'executing');
      await put({ scope: 'repositories:person' }, 'stop', 'executing');
      await put({ runId: other.id }, 'stop', 'succeeded');
      await put({ runId: other.id }, 'rebase', 'accepted');
      await put({ runId: other.id }, 'stop', 'failed');
      await put({ runId: other.id }, 'noop', 'superseded');
      return { db, run, ids: (rows: CommandEntity[]) => rows.map((command) => command.idempotencyKey) };
    }

    /** The plan of the one statement a read sends, by the values it was sent with. */
    async function planOfRead(db: Awaited<ReturnType<typeof repositoryDatabase>>, read: () => Promise<unknown>) {
      const dataSource = db.app.get(DataSource);
      const { counted } = await measureStatements(dataSource, read);
      expect(counted).toHaveLength(1);
      return queryPlan(dataSource, counted[0].text, counted[0].values);
    }

    it('lists the accepted and the executing commands oldest first, each by an index of its own', async () => {
      const { db, ids } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        expect(ids(await commands.listAccepted())).toEqual(['key-1', 'key-5']);
        expect(ids(await commands.listExecuting())).toEqual(['key-2', 'key-3']);
        const accepted = await planOfRead(db, () => commands.listAccepted());
        const executing = await planOfRead(db, () => commands.listExecuting());
        expect(accepted.indexes).toEqual(['IDX_commands_accepted']);
        expect(executing.indexes).toEqual(['IDX_commands_executing']);
        expect([...accepted.sequentialScans, ...executing.sequentialScans]).toEqual([]);
      } finally {
        await db.close();
      }
    });

    it('supersedes the accepted commands of one run in one statement and leaves its executing ones and the other runs as they are', async () => {
      const { db, run, ids } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        const { statements } = await meterDatabase(db.app.get(DataSource)).measure(() => commands.supersede(run.id));
        expect(statements).toBe(1);
        expect(ids(await commands.listAccepted())).toEqual(['key-5']);
        expect(ids(await commands.listExecuting())).toEqual(['key-2', 'key-3']);
      } finally {
        await db.close();
      }
    });

    it('gives the keys of the stops that are open in one statement, a stop of no run by its scope, and leaves out the ended ones', async () => {
      const { db, run } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        const { result, statements } = await meterDatabase(db.app.get(DataSource)).measure(() =>
          commands.stoppingKeys(),
        );
        expect(statements).toBe(1);
        expect(result.sort()).toEqual([run.key, 'repositories:person'].sort());
        const plan = await planOfRead(db, () => commands.stoppingKeys());
        expect(plan.indexes).toContain('IDX_commands_stops');
        expect(plan.sequentialScans).not.toContain('commands');
      } finally {
        await db.close();
      }
    });

    it('gives no key for the stop of a run that is gone', async () => {
      const { db, run } = await seeded();
      try {
        await db.app
          .get(DataSource)
          .query('UPDATE commands SET run_id = 999999 WHERE run_id = $1 AND type = $2', [run.id, 'stop']);
        expect(await db.app.get(CommandRepository).stoppingKeys()).toEqual(['repositories:person']);
      } finally {
        await db.close();
      }
    });
  });

  describe('the commands of many runs by the start of their key', () => {
    const PREFIX = 'wait_50%-';

    async function seeded() {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      const first = await runs.begin('run-1', 'implement');
      const second = await runs.begin('run-2', 'implement');
      const idle = await runs.begin('run-3', 'implement');
      const store = db.app.get(DataSource).getRepository(CommandEntity);
      let count = 0;
      const put = (runId: number, idempotencyKey: string) => {
        count += 1;
        const at = `2026-11-28T10:00:0${count}.000Z`;
        return store.insert({
          id: `00000000-0000-4000-8000-00000000000${count}`,
          runId,
          scope: null,
          type: 'rebase',
          payload: '{}',
          idempotencyKey,
          expectedRevision: null,
          actor: null,
          state: 'succeeded',
          result: null,
          createdAt: at,
          updatedAt: at,
        });
      };
      await put(first.id, `${PREFIX}old`);
      await put(first.id, `${PREFIX}new`);
      await put(first.id, 'wait_50%-'.toUpperCase());
      await put(first.id, 'wait_505-other');
      await put(second.id, `${PREFIX}only`);
      await put(second.id, 'another');
      return { db, ids: [first.id, second.id, idle.id] };
    }

    it('reads the commands of every run in one statement and gives what the single read gives for each run', async () => {
      const { db, ids } = await seeded();
      try {
        const commands = db.app.get(CommandRepository);
        const meter = meterDatabase(db.app.get(DataSource));
        const many = await meter.measure(() => commands.latestByKeyPrefixOf(ids, PREFIX));
        expect(commandReads(many.sources)).toHaveLength(1);
        expect([...many.result.keys()]).toEqual(ids);
        for (const id of ids) {
          expect(many.result.get(id)?.[0] ?? null).toEqual(await commands.latestByKeyPrefix(id, PREFIX));
        }
        expect(many.result.get(ids[0])?.map((command) => command.idempotencyKey)).toEqual([
          `${PREFIX}new`,
          `${PREFIX}old`,
        ]);
        expect(many.result.get(ids[1])?.map((command) => command.idempotencyKey)).toEqual([`${PREFIX}only`]);
        expect(many.result.get(ids[2])).toEqual([]);
      } finally {
        await db.close();
      }
    });

    it('sends no statement for no runs', async () => {
      const { db } = await seeded();
      try {
        const meter = meterDatabase(db.app.get(DataSource));
        const none = await meter.measure(() => db.app.get(CommandRepository).latestByKeyPrefixOf([], PREFIX));
        expect(none.result.size).toBe(0);
        expect(commandReads(none.sources)).toEqual([]);
      } finally {
        await db.close();
      }
    });
  });

  it('removes the ended commands of no run that ended before the limit, and keeps the rest', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).begin('run-1', 'implement');
      const commands = db.app.get(CommandRepository);
      const scoped = async (type: 'create-repository' | 'remote-refresh', idempotencyKey: string) =>
        (await commands.acceptScoped({ type, scope: 'repositories:ann', payload: {}, idempotencyKey, actor: 'ann' }))
          .command.id;
      const oldSucceeded = await scoped('create-repository', 'old-succeeded');
      const oldFailed = await scoped('remote-refresh', 'old-failed');
      const executing = await scoped('remote-refresh', 'executing');
      const accepted = await scoped('remote-refresh', 'accepted');
      await commands.finish(oldSucceeded, 'succeeded', {});
      await commands.finish(oldFailed, 'failed', { message: 'no' });
      await commands.start(executing);
      const now = db.clock.iso();
      const runCommand = '00000000-0000-4000-8000-000000000001';
      await db.app.get(DataSource).getRepository(CommandEntity).insert({
        id: runCommand,
        runId: run.id,
        scope: null,
        type: 'rebase',
        payload: '{}',
        idempotencyKey: 'run-command',
        expectedRevision: null,
        actor: null,
        state: 'succeeded',
        result: null,
        createdAt: now,
        updatedAt: now,
      });
      db.clock.advance(2 * DAY_MS);
      const newerEnded = await scoped('remote-refresh', 'newer-ended');
      await commands.finish(newerEnded, 'succeeded', {});
      db.clock.advance(2 * DAY_MS);

      const removed = await commands.removeEndedOfNoRun(new Date(db.clock.now() - 3 * DAY_MS).toISOString());

      expect(removed).toBe(2);
      expect(await commands.find(oldSucceeded)).toBeNull();
      expect(await commands.find(oldFailed)).toBeNull();
      for (const id of [executing, accepted, newerEnded, runCommand]) {
        expect(await commands.find(id)).not.toBeNull();
      }
    } finally {
      await db.close();
    }
  });

  describe('person messages', () => {
    const start = (startedBy: string | null, key = 'run-1', idempotencyKey?: string) => ({
      type: 'start' as const,
      key,
      payload: {},
      idempotencyKey,
      create: { targetPath: null, startedBy },
      admit: () => undefined,
    });
    const answer = (actor: string | null, key = 'run-1') => ({
      type: 'answer' as const,
      key,
      payload: { answers: [] },
      actor,
      admit: () => undefined,
    });

    it('keeps one message for a run a person starts, once per idempotency key, and none for a machine start', async () => {
      const db = await repositoryDatabase();
      try {
        const commands = db.app.get(CommandRepository);

        await commands.accept(start('ana', 'run-1', 'k1'));
        await commands.accept(start('ana', 'run-1', 'k1'));
        await commands.accept(start(null, 'run-2'));
        await commands.accept(start(LEGACY_MACHINE, 'run-3'));

        expect(await keptMessages(db, ['all'])).toEqual({ quarters: [[null, null, 1]], totals: { all: 1 } });
      } finally {
        await db.close();
      }
    });

    it('keeps one message for the start of a backlog task a person starts, in the split of its backlog and milestone', async () => {
      const db = await repositoryDatabase();
      try {
        const run = await db.app.get(RunRepository).openWaiting('task-1', '/target');
        await db.app
          .get(DataSource)
          .getRepository(RunEntity)
          .update({ id: run.id }, { backlogId: 4, milestoneId: 7, startedBy: 'ana' });

        await db.app.get(CommandRepository).accept({ ...start('ana', 'task-1'), create: undefined });

        expect(await keptMessages(db, ['all', 'backlog:4', 'milestone:7'])).toEqual({
          quarters: [[4, 7, 1]],
          totals: { all: 1, 'backlog:4': 1, 'milestone:7': 1 },
        });
      } finally {
        await db.close();
      }
    });

    it('keeps one message for a run whose first start failed and that starts again', async () => {
      const db = await repositoryDatabase();
      try {
        const commands = db.app.get(CommandRepository);

        const first = await commands.accept(start('ana', 'run-1', 'k1'));
        await commands.finish(first.command.id, 'failed', { error: 'did not start' }, { releaseKey: true });
        await commands.accept(start('ana', 'run-1', 'k2'));

        expect(await keptMessages(db, ['all'])).toEqual({ quarters: [[null, null, 1]], totals: { all: 1 } });
      } finally {
        await db.close();
      }
    });

    it("keeps one message for a person's answer, and none for a machine answer", async () => {
      const db = await repositoryDatabase();
      try {
        const commands = db.app.get(CommandRepository);
        await db.app.get(RunRepository).openWaiting('run-1', '/target');

        await commands.accept(answer('ana'));
        await commands.accept(answer(null));

        expect(await keptMessages(db, ['all'])).toEqual({ quarters: [[null, null, 1]], totals: { all: 1 } });
      } finally {
        await db.close();
      }
    });
  });
});
