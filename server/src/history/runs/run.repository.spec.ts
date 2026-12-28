import { Client } from 'pg';
import { backgroundWork } from '../../core/runtime/background-work';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { databaseEnv } from '../../testing/migrated-database.spec-helpers';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { BacklogRepository } from '../backlog/backlog.repository';
import { DocumentRepository } from '../documents/document.repository';
import { root, runDir } from '../files/run-paths';
import { repositoryDatabase } from '../repository.spec-helpers';
import { refusedAsBusy } from '../commands/run-busy';
import { RunRepository } from './run.repository';
import { parsePassFailure } from '../waits/pass-failure';
import { LiveHub } from '../../live/live.hub';
import type { LiveChange } from '../../live/change';
import { RunEntity } from './run.entity';
import { DataSource } from 'typeorm';
import { REASON } from '../../contract/states/run-state';
import { startWaitColumns, storedState, writeRunState } from '../run-state';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { onOperationEnd, type OperationReport } from '../../core/runtime/operation';

describe('RunRepository', () => {
  it('creates, reads, updates and removes a run through the facade', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      expect(await runs.findRun(run.key)).toEqual(run);
      expect(await runs.listRuns()).toEqual([run]);
      expect(runs.held(run)).toBe(false);
      db.clock.advance(1000);
      run.prompt = 'updated';
      await storeRun(runs, run);
      expect((await runs.findRun(run.key))?.prompt).toBe('updated');
      expect((await runs.findRun(run.key))?.updatedAt).toBe(db.clock.iso());
      db.config.env.AGENTS_IMPLEMENT = 'codex:gpt-6.1-sol';
      const started = await runs.begin(run.key, 'research');
      expect(started.status).toBe('running');
      expect(started.runtime).toBe('codex');
      expect(runs.held(started)).toBe(true);
      const refused = await runs.begin(run.key, 'research').catch((error: unknown) => error);
      expect(refusedAsBusy(refused)).toBe(true);
      expect(refused).toMatchObject({ message: 'run-1 is already running' });
      expect(root(db.config)).toBe(db.root);
      expect(runDir(db.config, run.key)).toBe(join(db.root, 'runs', run.key));
      await runs.remove(started);
      expect(await runs.findRun(run.key)).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('records the base tip of each repository and keeps the ones recorded before', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      expect((await runs.findRun(run.key))?.baseTips).toBeNull();
      await runs.recordBaseTips(run.key, { web: 'aaa' });
      await runs.recordBaseTips(run.key, { api: 'bbb' });
      await runs.recordBaseTips('missing', { web: 'ccc' });
      expect((await runs.findRun(run.key))?.baseTips).toEqual({ web: 'aaa', api: 'bbb' });
    } finally {
      await db.close();
    }
  });

  it('writes only what the copy changed, so a change made since it was read stays', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const copy = (await runs.findRun('run-1'))!;
      await runs.markWorkspaceRemoved('run-1');
      await runs.bumpGeneration('run-1');
      copy.prompt = 'new';
      const saved = await storeRun(runs, copy);
      const row = (await runs.findRun('run-1'))!;
      expect(row).toEqual(expect.objectContaining({ prompt: 'new', workspace: 'removed', generation: 1 }));
      expect(saved).toEqual(row);
    } finally {
      await db.close();
    }
  });

  it('raises the generation once for one Replay command, for another command, and for a call with no command', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const generation = async () => (await runs.findRun('run-1'))!.generation;
      await runs.bumpGeneration('run-1', 'replay-1');
      await runs.bumpGeneration('run-1', 'replay-1');
      expect([await generation(), (await runs.findRun('run-1'))!.replayCommand]).toEqual([1, 'replay-1']);
      await runs.bumpGeneration('run-1', 'replay-2');
      expect([await generation(), (await runs.findRun('run-1'))!.replayCommand]).toEqual([2, 'replay-2']);
      await runs.bumpGeneration('run-1');
      expect(await generation()).toBe(3);
    } finally {
      await db.close();
    }
  });

  it('changes a run and returns the stored row', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      db.clock.advance(1000);
      const changed = await runs.change('run-1', (run) => {
        run.prompt = 'new';
      });
      expect(changed).toEqual((await runs.findRun('run-1'))!);
      expect(changed).toEqual(expect.objectContaining({ prompt: 'new', updatedAt: db.clock.iso() }));
    } finally {
      await db.close();
    }
  });

  it.each(['done', 'failed'])('stamps the ended time of a run a change ends as %s without a time', async (status) => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      db.clock.advance(1000);
      const ended = await runs.change('run-1', (run) => writeRunState(run, { status }));
      expect(ended.endedAt).toBe(db.clock.iso());
      db.clock.advance(1000);
      const again = await runs.change('run-1', (run) => writeRunState(run, { status }));
      expect(again.endedAt).toBe(ended.endedAt);
    } finally {
      await db.close();
    }
  });

  describe('changeUnlessBacklogPaused', () => {
    async function ofBacklog(paused: boolean) {
      const db = await repositoryDatabase();
      const runs = db.app.get(RunRepository);
      const backlog = await db.app.get(BacklogRepository).saveBacklog({
        name: 'crm',
        owner: 'ada',
        repositories: ['web'],
        mergeMode: 'green',
        paused,
        createdAt: db.clock.iso(),
      });
      await runs.openWaiting('run-1', '/target');
      await db.app.get(DataSource).getRepository(RunEntity).update({ key: 'run-1' }, { backlogId: backlog.id });
      return { db, runs, backlog };
    }

    it('changes a run of an open backlog and returns the stored row, as change does', async () => {
      const { db, runs } = await ofBacklog(false);
      try {
        db.clock.advance(1000);
        const changed = await runs.changeUnlessBacklogPaused('run-1', (run) => {
          run.prompt = 'new';
        });
        expect(changed).toEqual((await runs.findRun('run-1'))!);
        expect(changed).toEqual(expect.objectContaining({ prompt: 'new', updatedAt: db.clock.iso() }));
      } finally {
        await db.close();
      }
    });

    it('writes nothing and gives null for a run of a paused backlog, and changes it once the backlog is open', async () => {
      const { db, runs, backlog } = await ofBacklog(true);
      try {
        const before = (await runs.findRun('run-1'))!;
        db.clock.advance(1000);
        const refused = await runs.changeUnlessBacklogPaused('run-1', (run) => {
          run.prompt = 'new';
          writeRunState(run, { status: 'failed' });
        });
        expect(refused).toBeNull();
        expect(await runs.findRun('run-1')).toEqual(before);

        await db.app.get(BacklogRepository).saveBacklog({ ...backlog, paused: false });
        const changed = await runs.changeUnlessBacklogPaused('run-1', (run) => {
          run.prompt = 'new';
        });
        expect(changed?.prompt).toBe('new');
      } finally {
        await db.close();
      }
    });

    it('writes nothing and gives null for a run whose task was skipped or whose run has ended', async () => {
      const { db, runs } = await ofBacklog(false);
      try {
        const rows = db.app.get(DataSource).getRepository(RunEntity);
        await rows.update({ key: 'run-1' }, { taskStatus: 'skipped' });
        expect(await runs.changeUnlessBacklogPaused('run-1', (run) => void (run.prompt = 'new'))).toBeNull();

        await rows.update({ key: 'run-1' }, { taskStatus: null });
        await runs.change('run-1', (run) => writeRunState(run, { status: 'done' }));
        expect(await runs.changeUnlessBacklogPaused('run-1', (run) => void (run.prompt = 'new'))).toBeNull();
        expect((await runs.findRun('run-1'))?.prompt).not.toBe('new');
      } finally {
        await db.close();
      }
    });

    it('writes nothing and gives null for a task whose revision moved since the start read it', async () => {
      const { db, runs } = await ofBacklog(false);
      try {
        const rows = db.app.get(DataSource).getRepository(RunEntity);
        await rows.update({ key: 'run-1' }, { taskRevision: 1 });
        expect(await runs.changeUnlessBacklogPaused('run-1', (run) => void (run.prompt = 'new'), 0)).toBeNull();
        expect((await runs.findRun('run-1'))?.prompt).not.toBe('new');

        const changed = await runs.changeUnlessBacklogPaused('run-1', (run) => void (run.prompt = 'new'), 1);
        expect(changed?.prompt).toBe('new');
      } finally {
        await db.close();
      }
    });

    it('changes a run that belongs to no backlog', async () => {
      const db = await repositoryDatabase();
      try {
        const runs = db.app.get(RunRepository);
        await runs.openWaiting('run-1', '/target');
        const changed = await runs.changeUnlessBacklogPaused('run-1', (run) => {
          run.prompt = 'new';
        });
        expect(changed?.prompt).toBe('new');
      } finally {
        await db.close();
      }
    });
  });

  it('writes nothing for a change that changes nothing', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const opened = await runs.openWaiting('run-1', '/target');
      db.clock.advance(1000);
      const same = await runs.change('run-1', (run) => {
        run.prompt = null;
      });
      expect(same.updatedAt).toBe(opened.updatedAt);
      expect((await runs.findRun('run-1'))!.updatedAt).toBe(opened.updatedAt);
    } finally {
      await db.close();
    }
  });

  /** Before each of the first `times` updates of a run row, a second connection runs `sql(n)`: the row changes between the read and the write. */
  function otherWriterBeforeUpdate(
    db: { root: string },
    sql: (attempt: number) => string,
    times: number,
  ): () => Promise<void> {
    const settings = databaseEnv(db.root);
    const other = new Client({
      host: settings.DATABASE_HOST,
      port: settings.DATABASE_PORT,
      user: settings.DATABASE_USER,
      password: settings.DATABASE_PASSWORD,
      database: settings.DATABASE_NAME,
    });
    const connected = other.connect();
    const real = Reflect.get<PostgresQueryRunner, 'query'>(PostgresQueryRunner.prototype, 'query');
    let attempts = 0;
    jest.spyOn(PostgresQueryRunner.prototype, 'query').mockImplementation(function (
      this: PostgresQueryRunner,
      ...args: Parameters<typeof real>
    ) {
      if (/^UPDATE "runs"/.test(args[0]) && attempts < times) {
        attempts += 1;
        return connected.then(() => other.query(sql(attempts))).then(() => real.apply(this, args));
      }
      return real.apply(this, args);
    });
    return async () => {
      jest.restoreAllMocks();
      await connected;
      await other.end();
    };
  }

  it('applies a change again on the new row when it lost to a write of the same column', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const seen: Array<string | null> = [];
      const stop = otherWriterBeforeUpdate(db, () => "UPDATE runs SET prompt = 'other'", 1);
      const changed = await runs.change('run-1', (run) => {
        seen.push(run.prompt);
        run.prompt = `${run.prompt ?? ''}+mine`;
      });
      await stop();
      expect(seen).toEqual([null, 'other']);
      expect(changed.prompt).toBe('other+mine');
      expect((await runs.findRun('run-1'))!.prompt).toBe('other+mine');
    } finally {
      await db.close();
    }
  });

  it('throws an error naming the run and the columns after three lost tries', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      let calls = 0;
      const stop = otherWriterBeforeUpdate(db, (attempt) => `UPDATE runs SET prompt = 'other ${attempt}'`, 3);
      await expect(
        runs.change('run-1', (run) => {
          calls += 1;
          run.prompt = 'mine';
        }),
      ).rejects.toThrow('run-1: prompt changed under every one of three tries; nothing was written');
      await stop();
      expect(calls).toBe(3);
      expect((await runs.findRun('run-1'))!.prompt).toBe('other 3');
    } finally {
      await db.close();
    }
  });

  it('writes nothing and names the run when its row was deleted', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const stop = otherWriterBeforeUpdate(db, () => 'DELETE FROM runs', 1);
      await expect(
        runs.change('run-1', (run) => {
          run.prompt = 'mine';
        }),
      ).rejects.toThrow('run-1: the run is gone; nothing was written');
      await stop();
      expect(await runs.findRun('run-1')).toBeNull();
      await expect(runs.change('run-1', () => undefined)).rejects.toThrow('run-1: the run is gone');
    } finally {
      await db.close();
    }
  });

  it('keeps both tips of two recordBaseTips for one run at once', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      await Promise.all([runs.recordBaseTips('run-1', { web: 'aaa' }), runs.recordBaseTips('run-1', { api: 'bbb' })]);
      expect((await runs.findRun('run-1'))?.baseTips).toEqual({ web: 'aaa', api: 'bbb' });
    } finally {
      await db.close();
    }
  });

  it('stamps since on a wait that a release or a change stores, from its clock', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const copy = await runs.begin('run-1', 'research');
      const began = db.clock.iso();
      await runs.release(copy, {
        status: 'waiting',
        reason: { code: 'REBASE_CONFLICT', message: 'conflict' },
      });
      expect(storedState((await runs.findRun('run-1'))!).reason).toMatchObject({ on: 'planner', since: began });
      db.clock.advance(1000);
      await runs.change('run-1', (row) =>
        writeRunState(row, { status: 'waiting', reason: { code: 'GIT_RULES', message: 'rule' } }),
      );
      expect(storedState((await runs.findRun('run-1'))!).reason).toMatchObject({
        code: 'GIT_RULES',
        since: db.clock.iso(),
      });
    } finally {
      await db.close();
    }
  });

  it('releases a held copy without setting back a title or generation written since', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const copy = await runs.begin('run-1', 'research');
      await runs.recordTitle((await runs.findRun('run-1'))!, 'A title');
      await runs.bumpGeneration('run-1');
      const released = await runs.release(copy, { status: 'waiting' });
      const row = (await runs.findRun('run-1'))!;
      expect(row).toEqual(
        expect.objectContaining({ status: 'waiting', activeAttempt: null, title: 'A title', generation: 1 }),
      );
      expect(copy).toEqual(row);
      expect(released).toEqual(row);
    } finally {
      await db.close();
    }
  });

  it('stores the state of the open questions in the write that releases the run to waiting', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const held = await runs.begin('run-1', 'research');
      await db.app.get(DocumentRepository).putDocument(held, 'questions', '- Which store?\n');
      const released = await runs.release(held, { status: 'waiting' });
      expect(storedState((await runs.findRun('run-1'))!).reason?.code).toBe('NEEDS_ANSWERS');
      expect(released.state).toBe('waiting');
    } finally {
      await db.close();
    }
  });

  it('stores the state of the open questions in the write of a change to waiting', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const held = await runs.begin('run-1', 'research');
      await db.app.get(DocumentRepository).putDocument(held, 'questions', '- Which store?\n');
      const changed = await runs.change('run-1', (run) => {
        writeRunState(run, { status: 'waiting' });
      });
      expect(storedState(changed).reason?.code).toBe('NEEDS_ANSWERS');
    } finally {
      await db.close();
    }
  });

  it('removes the run folder with it, so a later run with the same key starts with none', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      const own = join(db.root, 'data', 'runs', 'run-1');
      const other = join(db.root, 'data', 'runs', 'run-10', 'logs');
      mkdirSync(join(own, 'logs'), { recursive: true });
      mkdirSync(join(own, 'agent-state'), { recursive: true });
      mkdirSync(other, { recursive: true });
      writeFileSync(join(own, 'logs', 'implement-a-command-0-log.txt'), 'out\n');
      writeFileSync(join(other, 'implement-a-command-0-log.txt'), 'out\n');
      await runs.remove(run);
      expect(existsSync(own)).toBe(false);
      expect(existsSync(other)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('reads the subtasks of two epics in one statement, in each epic document order, with no epic row and no brief', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const documents = db.app.get(DocumentRepository);
      const order = async (key: string, ids: string[]) => {
        const epic = await runs.openWaiting(key, '/target');
        const body = JSON.stringify(ids.map((id) => ({ id, title: id, description: '', files: [], proof: '' })));
        await documents.putDocument(epic, 'subtasks', body);
        for (const id of ['a', 'b']) await runs.openSubtask(`${key}-${id}`, epic.id, id);
        return epic;
      };
      const first = await order('e-1', ['b', 'a']);
      const second = await order('e-2', ['a', 'b']);
      await backgroundWork.settled();
      const { result: lines, sources: sent } = await meterDatabase(db.app.get(DataSource)).measure(() =>
        runs.children([first.id, second.id]),
      );
      const runReads = sent.filter((sql) => /FROM "?runs"?/i.test(sql));
      expect(runReads).toHaveLength(1);
      expect(runReads[0]).not.toMatch(/prompt/i);
      expect(lines.get(first.id)?.map((line) => line.key)).toEqual(['e-1-b', 'e-1-a']);
      expect(lines.get(second.id)?.map((line) => line.key)).toEqual(['e-2-a', 'e-2-b']);
      expect((await runs.childLines(first)).map((line) => line.key)).toEqual(['e-1-b', 'e-1-a']);
    } finally {
      await db.close();
    }
  });

  it('lists the subtasks of a run in the task order of its subtasks document and finds one by task id', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const parent = await runs.openWaiting('p-1', '/target');
      await db.app
        .get(DocumentRepository)
        .putDocument(
          parent,
          'subtasks',
          JSON.stringify(['b', 'a'].map((id) => ({ id, title: id, description: '', files: [], proof: '' }))),
        );
      await runs.openSubtask('p-1-a', parent.id, 'a');
      await runs.openSubtask('p-1-b', parent.id, 'b');
      await runs.openWaiting('other', '/target');

      expect((await runs.childLines(parent)).map((run) => run.key)).toEqual(['p-1-b', 'p-1-a']);
      expect((await runs.findSubtask(parent, 'a'))?.key).toBe('p-1-a');
      expect(await runs.findSubtask(parent, 'c')).toBeNull();
      expect(await runs.childLines((await runs.findRun('other'))!)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('reads the subtasks of an epic in its document order with no brief, and the task columns of runs by id in one statement', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const parent = await runs.openWaiting('p-1', '/target');
      await db.app
        .get(DocumentRepository)
        .putDocument(
          parent,
          'subtasks',
          JSON.stringify(['b', 'a'].map((id) => ({ id, title: id, description: '', files: [], proof: '' }))),
        );
      const first = await runs.openSubtask('p-1-a', parent.id, 'a');
      const second = await runs.openSubtask('p-1-b', parent.id, 'b');
      await db.app
        .get(DataSource)
        .query(`UPDATE runs SET prompt = 'Brief of a part' || repeat('x', 1500) || 'TAIL-MARKER' WHERE id = $1`, [first.id]);
      await backgroundWork.settled();
      const meter = meterDatabase(db.app.get(DataSource));

      const parts = await meter.measure(() => runs.listedChildRuns(parent));
      const chips = await meter.measure(() => runs.taskStateRows([second.id, 0, first.id]));

      expect(parts.result.map((part) => part.key)).toEqual(['p-1-b', 'p-1-a']);
      expect(parts.result.every((part) => !('prompt' in part))).toBe(true);
      expect(parts.strings.join('\n')).not.toContain('TAIL-MARKER');
      expect(chips.result.map((row) => [row.key, row.taskId])).toEqual([
        ['p-1-b', 'b'],
        ['p-1-a', 'a'],
      ]);
      expect(chips.sources).toHaveLength(1);
      expect(chips.strings.join('\n')).not.toContain('TAIL-MARKER');
      expect(await runs.listedChildRuns((await runs.findRun('p-1-a'))!)).toEqual([]);
      expect(await runs.taskStateRows([])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('refuses to split a subtask and allows a run without a parent', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const parent = await runs.openWaiting('p-1', '/target');
      const child = await runs.openSubtask('p-1-a', parent.id, 'a');

      expect(() => runs.assertSplittable(child)).toThrow('a subtask cannot be split');
      expect(() => runs.assertSplittable(parent)).not.toThrow();
    } finally {
      await db.close();
    }
  });
  it('lists the runs of any of several filters, and the runs with the named keys, in chunks', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('w-1', '/target');
      await runs.begin('r-1', 'research');
      const stopped = await runs.openWaiting('s-1', '/target');
      writeRunState(stopped, { status: 'stopped', currentStep: 'research' });
      await storeRun(runs, stopped);

      const either = await runs.listRuns([{ status: 'running' }, { key: 's-1' }]);
      expect(either.map((run) => run.key).sort()).toEqual(['r-1', 's-1']);

      const keys = ['w-1', ...Array.from({ length: 600 }, (_, at) => `missing-${at}`), 's-1'];
      const found = await runs.listByKeys(keys);
      expect(found.map((run) => run.key).sort()).toEqual(['s-1', 'w-1']);
      expect(await runs.listByKeys([])).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('lists only the merged or closed epics that still have a subtask to close', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const merge = { merged: { demo: { sha: 'abc', by: 'queue', at: '2026-05-01T10:00:00Z', url: null } } };
      const epic = async (key: string, children: { taskId: string; done: boolean; freed: boolean }[], done = true) => {
        const parent = await runs.openWaiting(key, '/target');
        parent.epicAt = '2026-01-01T00:00:00.000Z';
        if (done) writeRunState(parent, { status: 'done', currentStep: 'done', merge });
        await storeRun(runs, parent);
        for (const { taskId, done: ended, freed } of children) {
          const child = await runs.openSubtask(`${key}-${taskId}`, parent.id, taskId);
          if (ended) writeRunState(child, { status: 'done', currentStep: 'done', merge });
          if (freed) child.workspace = 'removed';
          await storeRun(runs, child);
        }
      };
      for (let at = 0; at < 20; at++) {
        await epic(`closed-${at}`, [{ taskId: 'a', done: true, freed: true }]);
      }
      await epic('working', [
        { taskId: 'a', done: true, freed: true },
        { taskId: 'b', done: false, freed: false },
      ]);
      await epic('unfreed', [{ taskId: 'a', done: true, freed: false }]);
      await epic('running-epic', [{ taskId: 'a', done: false, freed: false }], false);
      const skipped = await runs.openWaiting('skipped-epic', '/target');
      skipped.epicAt = '2026-01-01T00:00:00.000Z';
      writeRunState(skipped, {
        status: 'done',
        currentStep: 'done',
        reason: { code: REASON.skipped, message: 'skipped' },
      });
      await storeRun(runs, skipped);
      await runs.openSubtask('skipped-epic-a', skipped.id, 'a');

      expect((await runs.listDoneEpicsWithOpenSubtasks()).map((run) => run.key).sort()).toEqual([
        'skipped-epic',
        'unfreed',
        'working',
      ]);
    } finally {
      await db.close();
    }
  });

  it('tells the live hub the columns each single-column record wrote', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      const run = await runs.openWaiting('run-1', '/target');
      const heard: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => heard.push(change));
      await runs.recordTitle(run, 'A title');
      await runs.bumpGeneration(run.key);
      await runs.markWorkspaceRemoved(run.key);
      await runs.clearWorkspaceRemoved(run.key);
      await runs.change(run.key, (row) => {
        row.taskNote = 'changed';
      });
      expect(heard).toEqual([
        { kind: 'run', key: 'run-1', columns: ['title'] },
        { kind: 'run', key: 'run-1', columns: ['generation'] },
        { kind: 'run', key: 'run-1', columns: ['workspace'] },
        { kind: 'run', key: 'run-1', columns: ['workspace', 'filesRemovedAt'] },
        { kind: 'run', key: 'run-1', columns: ['taskNote'], row: expect.objectContaining({ taskNote: 'changed' }) },
      ]);
    } finally {
      await db.close();
    }
  });

  describe('recordStartWait', () => {
    const wait = startWaitColumns({ code: 'AGENT_PLACE', message: 'Waiting for a free agent place (4 of 4 busy)' });

    async function waiting() {
      const db = await repositoryDatabase();
      const dataSource = db.app.get(DataSource);
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const noticed: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => noticed.push(change));
      const row = () => dataSource.getRepository(RunEntity).findOneByOrFail({ id: run.id });
      return { db, dataSource, runs: db.app.get(RunRepository), run, noticed, row };
    }

    it('stores the wait of a running run without a new revision, and nothing when it is unchanged', async () => {
      const { db, dataSource, runs, run, noticed, row } = await waiting();
      try {
        await dataSource.getRepository(RunEntity).update({ id: run.id }, { status: 'running' });
        const seen = await row();
        expect(await runs.recordStartWait(seen, wait)).toBe(true);
        expect(await row()).toMatchObject({ ...wait, revision: seen.revision });
        expect(noticed).toEqual([{ kind: 'run', key: run.key, columns: ['stateReason'] }]);
        expect(await runs.recordStartWait(await row(), wait)).toBe(false);
        expect(noticed).toHaveLength(1);
      } finally {
        await db.close();
      }
    });

    it('writes nothing once the run no longer runs', async () => {
      const { db, runs, row } = await waiting();
      try {
        const seen = await row();
        expect(await runs.recordStartWait(seen, wait)).toBe(false);
        expect(await row()).toMatchObject({ state: seen.state, stateReason: seen.stateReason });
      } finally {
        await db.close();
      }
    });
  });

  describe('recordPassFailure', () => {
    const first = {
      message: 'implement failed: boom (E-aaaaaaaa)',
      errorId: 'E-aaaaaaaa',
      since: '2026-12-14T10:00:00.000Z',
    };

    async function opened() {
      const db = await repositoryDatabase();
      const run = await db.app.get(RunRepository).openWaiting('run-1', '/target');
      const noticed: LiveChange[] = [];
      db.app.get(LiveHub).onChanged((change) => noticed.push(change));
      const row = () => db.app.get(DataSource).getRepository(RunEntity).findOneByOrFail({ id: run.id });
      return { db, runs: db.app.get(RunRepository), run, noticed, row };
    }

    it('sets only its column, keeps the first since and clears it', async () => {
      const { db, runs, run, noticed, row } = await opened();
      try {
        const seen = await row();
        await runs.recordPassFailure(run.key, first);
        expect(parsePassFailure((await row()).lastPassFailure)).toEqual(first);
        expect(await row()).toMatchObject({
          status: seen.status,
          stateReason: seen.stateReason,
          revision: seen.revision,
          updatedAt: seen.updatedAt,
        });
        const later = {
          message: 'implement failed: bang (E-bbbbbbbb)',
          errorId: 'E-bbbbbbbb',
          since: '2026-12-14T11:00:00.000Z',
        };
        await runs.recordPassFailure(run.key, later);
        expect(parsePassFailure((await row()).lastPassFailure)).toEqual({ ...later, since: first.since });
        await runs.recordPassFailure(run.key, null);
        expect((await row()).lastPassFailure).toBeNull();
        expect(noticed).toEqual(Array(3).fill({ kind: 'run', key: run.key, columns: ['lastPassFailure'] }));
      } finally {
        await db.close();
      }
    });

    it('does nothing when it clears an empty column', async () => {
      const { db, runs, run, noticed, row } = await opened();
      try {
        await runs.recordPassFailure(run.key, null);
        expect((await row()).lastPassFailure).toBeNull();
        expect(noticed).toEqual([]);
      } finally {
        await db.close();
      }
    });

    it('reads no failure from an unset or malformed column', () => {
      expect(parsePassFailure(null)).toBeNull();
      expect(parsePassFailure('{not json')).toBeNull();
      expect(parsePassFailure('{"message":1}')).toBeNull();
    });
  });
});

describe('a write of a run counted as a status change', () => {
  /** The status changes that end while `work` runs. */
  async function statusChanges(work: () => Promise<unknown>): Promise<OperationReport[]> {
    const ended: OperationReport[] = [];
    const stop = onOperationEnd((report) => {
      if (report.kind === 'status change') ended.push(report);
    });
    try {
      await work();
    } finally {
      stop();
    }
    return ended;
  }

  const isUpdate = (text: string) => /^\s*UPDATE "runs"/.test(text);

  it('ends one status change that holds the update and names the run, for a change of status, changeUnlessBacklogPaused and a claim', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const claimed = await statusChanges(() => runs.claim('run-1', 'research'));
      const changed = await statusChanges(() =>
        runs.change('run-1', (run) => writeRunState(run, { status: 'failed' })),
      );
      const unlessPaused = await statusChanges(() =>
        runs.changeUnlessBacklogPaused('run-1', (run) => writeRunState(run, { status: 'waiting' })),
      );
      for (const reports of [claimed, changed, unlessPaused]) {
        expect(reports).toHaveLength(1);
        expect(reports[0].changed).toEqual(['run-1']);
        expect(reports[0].statements.some((statement) => isUpdate(statement.text))).toBe(true);
      }
    } finally {
      await db.close();
    }
  });

  it('ends no status change for a write that changes no state column', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const reports = await statusChanges(async () => {
        await runs.change('run-1', (run) => {
          run.title = 'A title';
        });
        await runs.recordTitle((await runs.findRun('run-1'))!, 'Another title');
      });
      expect(reports).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('ends one status change for a release, which reads no run after its update, and gives the stored row', async () => {
    const db = await repositoryDatabase();
    try {
      const runs = db.app.get(RunRepository);
      await runs.openWaiting('run-1', '/target');
      const held = await runs.begin('run-1', 'research');
      let released: RunEntity | undefined;
      const reports = await statusChanges(async () => {
        released = await runs.release(held, { status: 'waiting' });
      });
      expect(reports).toHaveLength(1);
      expect(reports[0].changed).toEqual(['run-1']);
      const after = reports[0].statements.map((statement) => statement.text).slice(
        reports[0].statements.findIndex((statement) => isUpdate(statement.text)) + 1,
      );
      expect(after.filter((text) => /FROM "runs"/.test(text))).toEqual([]);
      expect(released).toEqual((await runs.findRun('run-1'))!);
    } finally {
      await db.close();
    }
  });
});
