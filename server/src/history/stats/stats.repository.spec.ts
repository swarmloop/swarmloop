import { DataSource } from 'typeorm';
import { REASON } from '../../contract/states/run-state';
import { countQueries } from '../../testing/query-count.spec-helpers';
import { DocumentEntity, RunEntity } from '../entities';
import { ServerStallEntity } from '../waits/server-stall.entities';
import { repositoryDatabase } from '../repository.spec-helpers';
import { StatsRepository } from './stats.repository';

function run(key: string, createdAt: string): Partial<RunEntity> {
  return {
    key,
    status: 'done',
    currentStep: 'done',
    runtime: 'claude',
    codeHost: '',
    createdAt,
    updatedAt: createdAt,
  };
}

describe('StatsRepository', () => {
  it('names the runs created from a time on with their agent, and every run when there is none', async () => {
    const db = await repositoryDatabase();
    try {
      const [old, recent] = await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save([
          { ...run('old', '2026-10-01T00:00:00.000Z'), prompt: 'Old work', runtime: 'codex' },
          { ...run('recent', '2026-11-05T00:00:00.000Z'), prompt: 'Recent work' },
        ]);
      const stats = db.app.get(StatsRepository);

      expect(await stats.runNames('2026-11-01T00:00:00.000Z')).toEqual([
        { id: recent.id, prompt: 'Recent work', runtime: 'claude' },
      ]);
      expect(await stats.runNames(null)).toEqual([
        { id: old.id, prompt: 'Old work', runtime: 'codex' },
        { id: recent.id, prompt: 'Recent work', runtime: 'claude' },
      ]);
    } finally {
      await db.close();
    }
  });

  it('reads the latest requirements of each of the runs asked, and none of the others', async () => {
    const db = await repositoryDatabase();
    try {
      const data = db.app.get(DataSource);
      const [first, second, other] = await data
        .getRepository(RunEntity)
        .save(['a', 'b', 'c'].map((key) => run(key, '2026-11-05T00:00:00.000Z')));
      const document = (runId: number, kind: string, body: string): Partial<DocumentEntity> => ({
        runId,
        stepStatId: 0,
        kind,
        attempt: 1,
        body,
        path: 'p',
        createdAt: '2026-11-05T00:00:00.000Z',
      });
      await data
        .getRepository(DocumentEntity)
        .save([
          document(first.id, 'requirements', 'first draft'),
          document(first.id, 'requirements', 'final'),
          document(first.id, 'research', 'not requirements'),
          document(second.id, 'requirements', 'second'),
          document(other.id, 'requirements', 'not asked'),
        ]);

      const found = await db.app.get(StatsRepository).requirementsOf([first.id, second.id]);

      expect([...found]).toEqual([
        [first.id, 'final'],
        [second.id, 'second'],
      ]);
      expect(await db.app.get(StatsRepository).requirementsOf([])).toEqual(new Map());
    } finally {
      await db.close();
    }
  });

  it('reads the server stalls from the start of the range, and all when there is none, also without runs', async () => {
    const db = await repositoryDatabase();
    try {
      const stall = (startedAt: string): Partial<ServerStallEntity> => ({
        startedAt,
        durationMs: 20_000,
        kind: 'host-paused',
        runningAgents: 0,
        runningChecks: 0,
        runningSetups: 0,
        cpuPercent: 0,
        memoryBytes: 0,
      });
      await db.app
        .get(DataSource)
        .getRepository(ServerStallEntity)
        .save([stall('2026-10-01T00:00:00.000Z'), stall('2026-11-05T00:00:00.000Z')]);
      const stats = db.app.get(StatsRepository);

      expect(await stats.stallsSince('2026-11-01T00:00:00.000Z')).toEqual([
        { startedAt: '2026-11-05T00:00:00.000Z', durationMs: 20_000, kind: 'host-paused' },
      ]);
      expect(await stats.stallsSince(null)).toHaveLength(2);
    } finally {
      await db.close();
    }
  });

  it('gives a run the prompt a name and a title need: a prefix when it holds the first text line, else the whole text', async () => {
    const db = await repositoryDatabase();
    try {
      const long = 'x'.repeat(5000);
      const marks = `${'-'.repeat(4500)}\nreal title\nmore`;
      const prompts = [`first line\n${long}`, long, marks, 'short'];
      await db.app
        .get(DataSource)
        .getRepository(RunEntity)
        .save(prompts.map((prompt, index) => ({ ...run(`prompt-${index}`, '2026-11-05T00:00:00.000Z'), prompt })));

      const names = await db.app.get(StatsRepository).runNames(null);

      const [prefixed, oneLine, markOnly, small] = names.map((row) => row.prompt ?? '');
      expect(prefixed.split('\n')[0]).toBe('first line');
      expect(oneLine).toBe(long);
      expect(markOnly).toBe(marks);
      expect(small).toBe('short');
    } finally {
      await db.close();
    }
  });

  describe('the medians of a range', () => {
    const DAY = '2026-11-10T08:00:00.000Z';
    const merged = (at: string): string => JSON.stringify({ merged: { 'acme/demo': { sha: 'abc', by: 'ada', at } } });
    const closed = JSON.stringify({ closed: { repo: 'acme/demo', by: null, at: '2026-11-09T08:00:00.000Z' } });
    /** A run done and closed: a skipped run is done with no merge outcome. */
    const done = { status: 'done', state: 'done', mergeOutcome: closed };

    /** Saves the runs, each parent before the subtasks that name it by `parent` (an index into the list). */
    async function medians(
      runs: (Partial<RunEntity> & { parent?: number })[],
      since: string | null = null,
      tzOffset = 0,
    ) {
      const db = await repositoryDatabase();
      try {
        const saved: RunEntity[] = [];
        for (const [index, { parent, ...fields }] of runs.entries()) {
          const [row] = await db.app
            .get(DataSource)
            .getRepository(RunEntity)
            .save([
              {
                ...run(`run-${index}`, DAY),
                ...fields,
                ...(parent === undefined ? {} : { parentRunId: saved[parent].id }),
              },
            ]);
          saved.push(row);
        }
        return await db.app.get(StatsRepository).mediansOf(since, tzOffset);
      } finally {
        await db.close();
      }
    }

    it('gives null medians and no day for a range with no runs, and sends one statement', async () => {
      const db = await repositoryDatabase();
      try {
        const found = await countQueries(db.app, () => db.app.get(StatsRepository).mediansOf(null, 0));

        expect(found.result).toEqual({
          range: { doneMs: null, toMergeMs: null },
          days: new Map(),
          tasks: { medianUsd: null, medianMs: null, medianReturns: null },
          epics: { medianUsd: null, medianMs: null, medianReturns: null },
        });
        expect(found.statements).toBe(1);
      } finally {
        await db.close();
      }
    });

    it('takes the median work time of the done runs with a time above 0, a run and its subtasks together', async () => {
      const found = await medians([
        { ...done, activeMs: 600_000 },
        { ...done, activeMs: 1_500_000 },
        { ...done, activeMs: 900_000, parent: 1 },
        { ...done, activeMs: 0 },
        { status: 'running', activeMs: 5_000_000 },
      ]);

      expect(found.range.doneMs).toBe(1_500_000);
    });

    it('counts a done run that has no state, as a run stored before states was', async () => {
      const found = await medians([{ status: 'done', activeMs: 600_000, spentUsd: 2 }]);

      expect(found.range.doneMs).toBe(600_000);
      expect([found.tasks.medianUsd, found.tasks.medianMs]).toEqual([2, 600_000]);
    });

    it('leaves a run done in the range but created before it out of every median', async () => {
      const found = await medians(
        [
          { ...done, activeMs: 600_000, createdAt: '2026-11-01T08:00:00.000Z', doneAt: DAY },
          { ...done, activeMs: 2_400_000, doneAt: DAY },
        ],
        '2026-11-05T00:00:00.000Z',
      );

      expect(found.range.doneMs).toBe(2_400_000);
    });

    it('takes the median time to merge of the range and of each local day, and none for a closed run', async () => {
      const found = await medians(
        [
          {
            ...done,
            createdAt: '2026-11-08T15:00:00.000Z',
            doneAt: '2026-11-08T12:00:00.000Z',
            mergeOutcome: merged('2026-11-08T14:00:00.000Z'),
          },
          {
            ...done,
            createdAt: '2026-11-08T15:30:00.000Z',
            doneAt: '2026-11-08T12:00:00.000Z',
            mergeOutcome: merged('2026-11-08T13:00:00.000Z'),
          },
          { ...done, createdAt: '2026-11-08T16:00:00.000Z', doneAt: '2026-11-08T16:00:00.000Z', mergeOutcome: closed },
          {
            ...done,
            createdAt: '2026-11-10T09:00:00.000Z',
            doneAt: '2026-11-10T10:00:00.000Z',
            mergeOutcome: merged('2026-11-10T10:30:00.000Z'),
          },
        ],
        null,
        0,
      );

      expect(found.range.toMergeMs).toBe(3_600_000);
      expect(found.days).toEqual(
        new Map([
          ['2026-11-08', 5_400_000],
          ['2026-11-10', 1_800_000],
        ]),
      );
    });

    it('puts a run on the local day of its start, ahead of UTC for a viewer east of it', async () => {
      const found = await medians(
        [
          {
            ...done,
            createdAt: '2026-11-08T23:30:00.000Z',
            doneAt: '2026-11-09T00:00:00.000Z',
            mergeOutcome: merged('2026-11-09T01:00:00.000Z'),
          },
        ],
        null,
        -60,
      );

      expect([...found.days.keys()]).toEqual(['2026-11-09']);
    });

    it('measures the time to merge from the latest merge of the run, and never below 0', async () => {
      const outcome = JSON.stringify({
        merged: {
          a: { sha: '1', by: null, at: '2026-11-10T09:00:00.000Z' },
          b: { sha: '2', by: null, at: '2026-11-10T11:00:00.000Z' },
        },
      });
      const found = await medians([
        { ...done, doneAt: '2026-11-10T10:00:00.000Z', mergeOutcome: outcome },
        { ...done, doneAt: '2026-11-10T10:00:00.000Z', mergeOutcome: merged('2026-11-10T09:00:00.000Z') },
      ]);

      expect(found.range.toMergeMs).toBe(1_800_000);
    });

    it('gives a run no time to merge when a time of it is not a time, and reads the other runs', async () => {
      const unreadable = JSON.stringify({ merged: { a: { sha: '1', by: null, at: 'x' } } });
      const found = await medians([
        { ...done, doneAt: '2026-11-10T10:00:00.000Z', mergeOutcome: unreadable },
        { ...done, doneAt: 'x', mergeOutcome: merged('2026-11-10T11:00:00.000Z') },
        { ...done, doneAt: '2026-11-10T10:00:00.000Z', mergeOutcome: merged('2026-11-10T10:30:00.000Z') },
      ]);

      expect(found.range.toMergeMs).toBe(1_800_000);
    });

    it('takes the median spend of tasks in cents and of epics with their subtasks, and leaves a planned run out', async () => {
      const planned = { status: 'waiting', state: 'waiting', stateReason: JSON.stringify({ code: REASON.notStarted }) };
      const found = await medians([
        { ...done, spentUsd: 2 },
        { ...done, spentUsd: 4.004 },
        { ...done, spentUsd: 30 },
        { ...planned, spentUsd: 1000 },
        { ...done, spentUsd: 1 },
        { ...done, spentUsd: 2, parent: 4 },
        { ...done, spentUsd: 3.5, parent: 4 },
      ]);

      expect(found.tasks.medianUsd).toBe(3.5);
      expect(found.epics.medianUsd).toBe(6.5);
    });

    it('takes the median time of tasks from their work and of epics from start to done, leaving out times of 0', async () => {
      const found = await medians([
        { ...done, activeMs: 0 },
        { ...done, activeMs: 10 },
        { ...done, activeMs: 20 },
        { ...done, activeMs: 40 },
        { ...done, createdAt: DAY, doneAt: '2026-11-10T10:00:00.000Z' },
        { ...done, activeMs: 5, parent: 4 },
      ]);

      expect(found.tasks.medianMs).toBe(15);
      expect(found.epics.medianMs).toBe(7_200_000);
    });

    it('takes the median returns of finished tasks, and of an epic with the returns of its subtasks', async () => {
      const found = await medians([
        { ...done, returns: 1 },
        { ...done, returns: 4 },
        { ...done, returns: 2 },
        { ...done, returns: 1 },
        { ...done, returns: 2, parent: 3 },
        { status: 'running', returns: 9 },
      ]);

      expect(found.tasks.medianReturns).toBe(2);
      expect(found.epics.medianReturns).toBe(3);
    });

    it('leaves a skipped task and a task still working out of the medians, and keeps a skipped subtask in its epic', async () => {
      /** A run skipped as `skipRun` stores it: done, with no merge outcome. */
      const skipped = { status: 'done', state: 'done', mergeOutcome: null };
      const found = await medians([
        { ...done, spentUsd: 1, returns: 0, mergeOutcome: closed },
        { ...done, spentUsd: 3, parent: 0, mergeOutcome: closed },
        { ...skipped, spentUsd: 5, parent: 0 },
        { ...skipped, spentUsd: 100 },
        { status: 'running', spentUsd: 50 },
      ]);

      expect(found.tasks.medianUsd).toBe(3);
      expect(found.epics.medianUsd).toBe(9);
    });
  });
});
