import { DataSource } from 'typeorm';
import { plannedStatements } from '../../../testing/query-count.spec-helpers';
import { RunEntity } from '../../entities';
import { repositoryDatabase } from '../../repository.spec-helpers';
import { run, seedHistory, type Database } from './page.spec-helpers';
import { StatsPageRepository } from './repository';
import type { RunRowsInput, RunSort, StatsRunRows } from './run-rows';

const UTC = { fromUtc: '2026-11-05T00:00:00.000Z', toUtc: '2026-11-06T00:00:00.000Z', tzOffset: 0 };
/** 5 November in India: the local day starts at 18:30 UTC of the day before. */
const IST = { fromUtc: '2026-11-04T18:30:00.000Z', toUtc: '2026-11-05T18:30:00.000Z', tzOffset: -330 };

const SORT_INDEX: Record<RunSort, string> = {
  cost: 'IDX_runs_top_cost',
  'sent-back': 'IDX_runs_top_returns',
  'edits-through-the-shell': 'IDX_runs_top_shell_edits',
  time: 'IDX_runs_top_time',
  started: 'IDX_runs_top_created_at',
};

type Orders = Record<RunSort, { desc: string[]; asc: string[] }>;

/**
 * The counted runs of the window in UTC, in each order: ties go by id in the order's direction. The fixed history of
 * the page's spec helpers gives each figure its value.
 */
const COUNTED_ORDER_UTC: Orders = {
  cost: {
    desc: ['task-skip', 'epic-1', 'task-b', 'task-a', 'edge-start', 'task-c', 'task-run'],
    asc: ['task-run', 'task-c', 'edge-start', 'task-a', 'task-b', 'epic-1', 'task-skip'],
  },
  'sent-back': {
    desc: ['epic-1', 'task-b', 'edge-start', 'task-run', 'task-skip', 'task-c', 'task-a'],
    asc: ['task-a', 'task-c', 'task-skip', 'task-run', 'edge-start', 'task-b', 'epic-1'],
  },
  'edits-through-the-shell': {
    desc: ['task-c', 'epic-1', 'task-a', 'edge-start', 'task-run', 'task-skip', 'task-b'],
    asc: ['task-b', 'task-skip', 'task-run', 'edge-start', 'task-a', 'epic-1', 'task-c'],
  },
  time: {
    desc: ['epic-1', 'task-b', 'task-a', 'task-c', 'task-run', 'edge-start', 'task-skip'],
    asc: ['task-skip', 'edge-start', 'task-run', 'task-c', 'task-a', 'task-b', 'epic-1'],
  },
  started: {
    desc: ['task-skip', 'task-c', 'task-b', 'task-run', 'epic-1', 'task-a', 'edge-start'],
    asc: ['edge-start', 'task-a', 'epic-1', 'task-run', 'task-b', 'task-c', 'task-skip'],
  },
};

/**
 * The counted runs of the window in India: the same runs as in UTC and `ist-start`, which started at 18:30 UTC on the
 * day before and so is in this local day only.
 */
const COUNTED_ORDER_IST: Orders = {
  cost: {
    desc: ['task-skip', 'epic-1', 'task-b', 'task-a', 'ist-start', 'edge-start', 'task-c', 'task-run'],
    asc: ['task-run', 'task-c', 'edge-start', 'ist-start', 'task-a', 'task-b', 'epic-1', 'task-skip'],
  },
  'sent-back': {
    desc: ['epic-1', 'task-b', 'ist-start', 'edge-start', 'task-run', 'task-skip', 'task-c', 'task-a'],
    asc: ['task-a', 'task-c', 'task-skip', 'task-run', 'edge-start', 'ist-start', 'task-b', 'epic-1'],
  },
  'edits-through-the-shell': {
    desc: ['task-c', 'epic-1', 'task-a', 'ist-start', 'edge-start', 'task-run', 'task-skip', 'task-b'],
    asc: ['task-b', 'task-skip', 'task-run', 'edge-start', 'ist-start', 'task-a', 'epic-1', 'task-c'],
  },
  time: {
    desc: ['epic-1', 'task-b', 'task-a', 'task-c', 'task-run', 'ist-start', 'edge-start', 'task-skip'],
    asc: ['task-skip', 'edge-start', 'ist-start', 'task-run', 'task-c', 'task-a', 'task-b', 'epic-1'],
  },
  started: {
    desc: ['task-skip', 'task-c', 'task-b', 'task-run', 'epic-1', 'task-a', 'edge-start', 'ist-start'],
    asc: ['ist-start', 'edge-start', 'task-a', 'epic-1', 'task-run', 'task-b', 'task-c', 'task-skip'],
  },
};

/** Each offset with its window, the counted runs of that window in each order, and their number. */
const OFFSETS = [
  { name: 'UTC', window: UTC, order: COUNTED_ORDER_UTC, total: 7 },
  { name: 'India', window: IST, order: COUNTED_ORDER_IST, total: 8 },
] as const;

describe('StatsPageRepository.runRows', () => {
  let db: Database;
  let repository: StatsPageRepository;

  beforeEach(async () => {
    db = await repositoryDatabase();
    await seedHistory(db);
    repository = db.app.get(StatsPageRepository);
  });

  afterEach(() => db.close());

  const list = (window: typeof UTC, input: Partial<RunRowsInput>): Promise<StatsRunRows> =>
    repository.runRows({ ...window, sort: 'cost', order: 'desc', all: true, ...input });
  const keysOf = (found: StatsRunRows): string[] => found.rows.map((row) => row.key);

  for (const { name, window, order, total } of OFFSETS) {
    for (const sort of Object.keys(order) as RunSort[]) {
      for (const direction of ['desc', 'asc'] as const) {
        it(`sorts the counted runs of the ${name} window by ${sort}, ${direction}, with ties by id in that direction`, async () => {
          const found = await list(window, { sort, order: direction });

          expect(keysOf(found)).toEqual(order[sort][direction]);
          expect(found.total).toBe(total);
        });
      }
    }

    it(`leaves out planned runs in the ${name} window, keeps skipped runs among the runs, and gives epics their own kind`, async () => {
      const found = await list(window, { sort: 'started', order: 'asc' });

      expect(keysOf(found)).not.toContain('planned');
      expect(keysOf(found)).not.toContain('planned-part');
      expect(found.rows.find((row) => row.key === 'task-skip')).toMatchObject({ kind: 'run', status: 'done' });
      expect(found.rows.find((row) => row.key === 'epic-1')).toMatchObject({ kind: 'epic', ms: 3000 });
      expect(found.rows.find((row) => row.key === 'task-run')).toMatchObject({ status: 'running' });
    });

    it(`shows the first ten rows, the total of every row, and every row when all is asked, in the ${name} window`, async () => {
      const runs = db.app.get(DataSource).getRepository(RunEntity);
      for (let index = 0; index < 10; index++) {
        await runs.save(
          run(`extra-${index}`, `2026-11-05T15:${String(index).padStart(2, '0')}:00.000Z`, { spentUsd: 0.1 }),
        );
      }

      const ten = await list(window, { sort: 'cost', order: 'desc', all: false });
      const every = await list(window, { sort: 'cost', order: 'desc', all: true });

      expect(ten.rows).toHaveLength(10);
      expect(ten.total).toBe(total + 10);
      expect(every.rows).toHaveLength(total + 10);
      expect(every.rows.slice(0, 10)).toEqual(ten.rows);
    });
  }

  it('lists the tasks with the parts of the epics, and leaves out the skipped and planned ones', async () => {
    const found = await list(UTC, { unit: 'tasks', sort: 'cost', order: 'desc' });

    expect(keysOf(found)).toEqual(['task-b', 'part-2', 'part-1', 'task-a', 'edge-start', 'task-c', 'task-run']);
    expect(found.total).toBe(7);
    expect(found.rows.every((row) => row.kind === 'task')).toBe(true);
  });

  it('lists the epics, with the span from the start to the done time as their time', async () => {
    const found = await list(UTC, { unit: 'epics', sort: 'time', order: 'desc' });

    expect(found.rows).toEqual([
      expect.objectContaining({ key: 'epic-1', kind: 'epic', usd: 6.5, returns: 2, shellEdits: 4, ms: 10800000 }),
    ]);
    expect(found.total).toBe(1);
  });

  it('lists the units that started in a local day or hour of the viewer, and no other', async () => {
    const day = (key: string, unit: 'tasks' | 'epics' = 'tasks') =>
      list(IST, { unit, sort: 'started', order: 'asc', bucket: { key, unit: 'day' } });
    const hour = (key: string, unit: 'tasks' | 'epics' = 'tasks') =>
      list(IST, { unit, sort: 'started', order: 'asc', bucket: { key, unit: 'hour' } });

    const localDay = await day('2026-11-05');
    expect(localDay.total).toBe(8);
    expect(localDay.rows.filter((row) => row.status === 'done')).toHaveLength(6);
    expect(keysOf(await hour('08'))).toEqual(['part-1', 'part-2']);
    expect(keysOf(await hour('05'))).toEqual(['edge-start']);
    expect(keysOf(await hour('00'))).toEqual(['ist-start']);
    expect(keysOf(await hour('07', 'epics'))).toEqual(['epic-1']);
    expect((await list(UTC, { unit: 'tasks', sort: 'started', order: 'asc' })).total).toBe(7);
  });

  it('plans each sort of the runs, the tasks and the epics without a sequential scan, in both offsets', async () => {
    for (const { window } of OFFSETS) {
      for (const sort of Object.keys(SORT_INDEX) as RunSort[]) {
        const { planned } = await plannedStatements(db.app, () =>
          repository.runRows({ ...window, sort, order: 'desc', all: false }),
        );
        expect(planned.flatMap((statement) => statement.sequentialScans)).toEqual([]);
        expect(planned.flatMap((statement) => statement.indexes)).toContain(SORT_INDEX[sort]);
      }
      for (const unit of ['tasks', 'epics'] as const) {
        const { planned } = await plannedStatements(db.app, () =>
          repository.runRows({ ...window, unit, sort: 'started', order: 'desc', all: false }),
        );
        expect(planned.flatMap((statement) => statement.sequentialScans)).toEqual([]);
      }
    }
  });
});

describe('StatsPageRepository.runRows, the prompt text a row shows', () => {
  const long = 'x'.repeat(5000);
  const marks = `${'-'.repeat(4500)}\nreal title\nmore`;
  const prompts = [`first line\n${long}`, long, marks, 'short'];

  let db: Database;
  let repository: StatsPageRepository;

  beforeEach(async () => {
    db = await repositoryDatabase();
    repository = db.app.get(StatsPageRepository);
    await db.app
      .get(DataSource)
      .getRepository(RunEntity)
      .save(prompts.map((prompt, index) => ({ ...run(`prompt-${index}`, '2026-11-05T08:00:00.000Z'), prompt })));
  });

  afterEach(() => db.close());

  const promptOf = async (key: string): Promise<string> => {
    const found = await repository.runRows({ ...UTC, sort: 'cost', order: 'desc', all: true });
    return found.rows.find((row) => row.key === key)?.prompt ?? '';
  };

  it('keeps the first line of a prompt whose body is long, as a prefix', async () => {
    expect((await promptOf('prompt-0')).split('\n')[0]).toBe('first line');
  });

  it('gives the whole text of one line of 5000 characters', async () => {
    expect(await promptOf('prompt-1')).toBe(long);
  });

  it('gives the whole text when the marks before the first text line run past 4096 characters', async () => {
    expect(await promptOf('prompt-2')).toBe(marks);
  });

  it('leaves a short prompt unchanged', async () => {
    expect(await promptOf('prompt-3')).toBe('short');
  });
});
