import type { MilestoneRecord } from '../../../history/backlog/writers';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import { chainBacklog } from './file-chain';

function record(slug: string, position: number, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: slug,
    attachmentsOwner: null,
    backlogId: 1,
    milestoneId: null,
    slug,
    title: slug,
    description: `Do ${slug}`,
    repositories: ['web'],
    covers: [],
    depends: [],
    files: [`${slug}.ts`],
    proof: [],
    attachments: [],
    manual: false,
    fixesMain: null,
    tunesChecks: null,
    status: 'waiting',
    runKey: null,
    runState: null,
    note: '',
    runNow: false,
    mergeOk: false,
    merged: {},
    madeBy: 'person',
    position,
    createdAt: '2026-11-12T10:00:00Z',
    ...overrides,
  };
}

function milestone(
  id: number,
  status: MilestoneRecord['status'],
  queuedAfterId: number | null = null,
): MilestoneRecord {
  return {
    id,
    backlogId: 1,
    number: id,
    title: `M${id}`,
    goal: '',
    status,
    queuedAfterId,
    createdAt: '2026-11-12T10:00:00Z',
  };
}

const MILESTONES = [milestone(1, 'active'), milestone(2, 'queued', 1)];

const dependsOf = (chained: ReturnType<typeof chainBacklog>) =>
  Object.fromEntries(chained.tasks.map((task) => [task.slug, task.depends]));

describe('chainBacklog', () => {
  it('chains two tasks that have not started by plan order, whatever the order of the list', () => {
    const chained = chainBacklog(
      [record('later', 2, { files: ['x.ts'] }), record('earlier', 1, { files: ['x.ts', 'y.ts'] })],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ later: ['earlier'], earlier: [] });
    expect(chained.touched).toEqual(['later']);
    expect(chained.decisions).toEqual(['later depends on earlier: both change x.ts']);
  });

  it('counts a started task as earlier than a task that has not started, even when its position is later', () => {
    const chained = chainBacklog(
      [
        record('waiting', 1, { files: ['x.ts'] }),
        record('running', 2, { files: ['x.ts'], runKey: 'running-1', status: 'running' }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ waiting: ['running'], running: [] });
    expect(chained.decisions).toEqual(['waiting depends on running: both change x.ts']);
  });

  it('never adds an edge to a started task', () => {
    const chained = chainBacklog(
      [
        record('a', 1, { files: ['x.ts'], runKey: 'a-1', status: 'running' }),
        record('b', 2, { files: ['x.ts'], runKey: 'b-1', status: 'running' }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(chained.touched).toEqual([]);
    expect(chained.decisions).toEqual([]);
    expect(dependsOf(chained)).toEqual({ a: [], b: [] });
  });

  it('adds no edge between a started task and the task it was made to depend on, though they share a file', () => {
    const chained = chainBacklog(
      [
        record('going', 1, {
          files: ['x.ts'],
          depends: ['fix'],
          runKey: 'going-1',
          status: 'running',
          runState: 'working',
        }),
        record('fix', 2, { files: ['x.ts'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(chained.touched).toEqual([]);
    expect(chained.decisions).toEqual([]);
    expect(dependsOf(chained)).toEqual({ going: ['fix'], fix: [] });
  });

  it.each(['failed', 'stopped'] as const)(
    'a task gets no edge to a started task whose run %s, and returns it as it is',
    (runState) => {
      const cannotMove = record('earlier', 1, { files: ['x.ts'], runKey: 'earlier-1', status: 'blocked', runState });
      const chained = chainBacklog([cannotMove, record('later', 2, { files: ['x.ts'] })], MILESTONES, new Map());
      expect(chained.tasks[0]).toBe(cannotMove);
      expect(dependsOf(chained).later).toEqual([]);
      expect(chained.touched).toEqual([]);
      expect(chained.decisions).toEqual([]);
    },
  );

  it.each(['working', 'waiting'] as const)('a task waits for a started task whose run is %s', (runState) => {
    const chained = chainBacklog(
      [
        record('earlier', 2, { files: ['x.ts'], runKey: 'earlier-1', status: 'running', runState }),
        record('later', 1, { files: ['x.ts'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ later: ['earlier'], earlier: [] });
    expect(chained.decisions).toEqual(['later depends on earlier: both change x.ts']);
  });

  it('gives a task that fixes main no chain edge while a started task shares its files', () => {
    const chained = chainBacklog(
      [
        record('fix', 2, { files: ['x.ts'], fixesMain: 'web' }),
        record('running', 1, { files: ['x.ts'], runKey: 'running-1', status: 'running', runState: 'working' }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ fix: [], running: [] });
    expect(chained.touched).toEqual([]);
    expect(chained.decisions).toEqual([]);
  });

  it('drops the chain edges a task that fixes main had and keeps a dependency a person wrote', () => {
    const chained = chainBacklog(
      [
        record('running', 1, { files: ['x.ts'], runKey: 'running-1', status: 'running', runState: 'working' }),
        record('fix', 2, {
          files: ['x.ts'],
          fixesMain: 'web',
          depends: ['running', 'asked'],
          chained: ['running'],
          runKey: 'fix-1',
          status: 'running',
          runState: 'working',
        }),
        record('asked', 3, { files: ['y.ts'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).fix).toEqual(['asked']);
    expect(chained.touched).toEqual(['fix']);
  });

  it('gives and gains no edge for a settled task, and returns it as it is', () => {
    const merged = record('done', 1, { files: ['x.ts'], status: 'merged', runKey: 'done-1' });
    const skipped = record('gone', 2, { files: ['x.ts'], status: 'skipped' });
    const chained = chainBacklog([merged, skipped, record('open', 3, { files: ['x.ts'] })], MILESTONES, new Map());
    expect(chained.tasks.slice(0, 2)).toEqual([merged, skipped]);
    expect(dependsOf(chained).open).toEqual([]);
    expect(chained.decisions).toEqual([]);
  });

  it('chains tasks that share a document as it chains any other file', () => {
    const chained = chainBacklog(
      [
        record('a', 1, { files: ['ARCHITECTURE.md'] }),
        record('b', 2, { files: ['skills/backlog-plan/SKILL.md', 'ARCHITECTURE.md'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(chained.decisions).toEqual(['b depends on a: both change ARCHITECTURE.md']);
  });

  it('keeps the depends a task had, requirement refs among them, and appends the added ones', () => {
    const chained = chainBacklog(
      [record('a', 1, { files: ['x.ts'] }), record('b', 2, { files: ['x.ts'], depends: ['M1.R1'] })],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).b).toEqual(['M1.R1', 'a']);
  });

  it('adds no edge between tasks a dependency path already joins', () => {
    const chained = chainBacklog(
      [
        record('a', 1, { files: ['x.ts'] }),
        record('b', 2, { files: ['y.ts'], depends: ['a'] }),
        record('c', 3, { files: ['x.ts'], depends: ['b'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(chained.decisions).toEqual([]);
  });

  it('puts the active milestone first and the queued chain after it, whatever the numbers and positions', () => {
    const milestones = [milestone(1, 'proposed'), milestone(2, 'queued', 3), milestone(3, 'active')];
    const chained = chainBacklog(
      [
        record('proposed', 1, { files: ['x.ts'], milestoneId: 1 }),
        record('queued', 2, { files: ['x.ts'], milestoneId: 2 }),
        record('active', 3, { files: ['x.ts'], milestoneId: 3 }),
      ],
      milestones,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ active: [], queued: ['active'], proposed: ['queued'] });
  });

  it('ranks a run now task with the active milestone, so it never waits for a task that starts later', () => {
    const chained = chainBacklog(
      [
        record('queued', 1, { files: ['x.ts'], milestoneId: 2 }),
        record('now', 2, { files: ['x.ts'], milestoneId: null, runNow: true }),
        record('active', 3, { files: ['x.ts'], milestoneId: 1 }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ queued: ['active'], now: [], active: ['now'] });
  });

  it('ranks a run now task before a proposed milestone when no milestone is active', () => {
    const chained = chainBacklog(
      [
        record('proposed', 1, { files: ['x.ts'], milestoneId: 1 }),
        record('now', 2, { files: ['x.ts'], milestoneId: null, runNow: true }),
      ],
      [milestone(1, 'proposed')],
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ proposed: ['now'], now: [] });
  });

  it('puts a task with no milestone after every task of a milestone', () => {
    const chained = chainBacklog(
      [
        record('item', 1, { files: ['x.ts'], milestoneId: null }),
        record('first', 2, { files: ['x.ts'], milestoneId: 1 }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained)).toEqual({ item: ['first'], first: [] });
  });

  it('drops the old chain edge and makes the reverse one after a swap of positions, with one new decision line', () => {
    const before = chainBacklog(
      [record('a', 1, { files: ['x.ts'] }), record('b', 2, { files: ['x.ts'] })],
      MILESTONES,
      new Map(),
    );
    expect(before.tasks[1]).toMatchObject({ depends: ['a'], chained: ['a'] });
    const swapped = chainBacklog(
      [
        { ...before.tasks[0], position: 2 },
        { ...before.tasks[1], position: 1 },
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(swapped)).toEqual({ a: ['b'], b: [] });
    expect(swapped.tasks[0]).toMatchObject({ chained: ['b'] });
    expect(swapped.touched.sort()).toEqual(['a', 'b']);
    expect(swapped.decisions).toEqual(['a depends on b: both change x.ts']);
  });

  it('keeps a dependency a person wrote through the remake, and no chain edge joins the tasks it joins', () => {
    const chained = chainBacklog(
      [record('a', 1, { files: ['x.ts'] }), record('b', 2, { files: ['x.ts'], depends: ['a'] })],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).b).toEqual(['a']);
    expect(chained.tasks[1].chained ?? []).toEqual([]);
    expect(chained.touched).toEqual([]);
    expect(chained.decisions).toEqual([]);
  });

  it('keeps the chain edge of a started task and adds none to it', () => {
    const running = record('running', 2, {
      files: ['x.ts', 'y.ts'],
      depends: ['first'],
      chained: ['first'],
      runKey: 'running-1',
      status: 'running',
      runState: 'working',
    });
    const chained = chainBacklog([record('first', 1, { files: ['y.ts'] }), running], MILESTONES, new Map());
    expect(chained.tasks[1]).toBe(running);
    expect(chained.touched).toEqual([]);
    expect(chained.decisions).toEqual([]);
  });

  it('gives no touched task and no decision when the backlog is chained again', () => {
    const once = chainBacklog(
      [record('a', 1, { files: ['x.ts'] }), record('b', 2, { files: ['x.ts'] })],
      MILESTONES,
      new Map(),
    );
    const again = chainBacklog(once.tasks, MILESTONES, new Map());
    expect(again.touched).toEqual([]);
    expect(again.decisions).toEqual([]);
    expect(dependsOf(again)).toEqual(dependsOf(once));
  });

  it('makes again an edge a person removed from the depends and says so', () => {
    const chained = chainBacklog(
      [record('a', 1, { files: ['x.ts'] }), record('b', 2, { files: ['x.ts'], depends: [], chained: ['a'] })],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).b).toEqual(['a']);
    expect(chained.touched).toEqual(['b']);
    expect(chained.decisions).toEqual(['b depends on a: both change x.ts']);
  });

  it('drops the chain edge to a task that is settled since', () => {
    const chained = chainBacklog(
      [
        record('done', 1, { files: ['x.ts'], status: 'merged', runKey: 'done-1' }),
        record('b', 2, { files: ['x.ts'], depends: ['done'], chained: ['done'] }),
      ],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).b).toEqual([]);
    expect(chained.touched).toEqual(['b']);
    expect(chained.decisions).toEqual([]);
  });

  it('chains a folder entry with a file under it', () => {
    const chained = chainBacklog(
      [record('a', 1, { files: ['server/src/api/'] }), record('b', 2, { files: ['server/src/api/x.ts'] })],
      MILESTONES,
      new Map(),
    );
    expect(dependsOf(chained).b).toEqual(['a']);
    expect(chained.decisions).toEqual(['b depends on a: both change server/src/api/x.ts']);
  });

  describe('with a docs list', () => {
    const DOCS = new Map([['web', ['architecture/']]]);

    it('ties no tasks that share only a doc file, which both keep in their files', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { files: ['architecture/backlog.md'] }),
          record('b', 2, { files: ['architecture/backlog.md'] }),
        ],
        MILESTONES,
        DOCS,
      );
      expect(dependsOf(chained)).toEqual({ a: [], b: [] });
      expect(chained.decisions).toEqual([]);
      expect(chained.tasks.map((task) => task.files)).toEqual([
        ['architecture/backlog.md'],
        ['architecture/backlog.md'],
      ]);
    });

    it('ties tasks that share a doc file and a code file, naming the code file', () => {
      const files = ['architecture/backlog.md', 'x.ts'];
      const chained = chainBacklog([record('a', 1, { files }), record('b', 2, { files })], MILESTONES, DOCS);
      expect(dependsOf(chained).b).toEqual(['a']);
      expect(chained.decisions).toEqual(['b depends on a: both change x.ts']);
    });

    it('ties them as before when the docs list is empty', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { files: ['architecture/backlog.md'] }),
          record('b', 2, { files: ['architecture/backlog.md'] }),
        ],
        MILESTONES,
        new Map(),
      );
      expect(dependsOf(chained).b).toEqual(['a']);
    });

    it('drops a chain edge that a doc file alone made at the next run, and touches the task', () => {
      const files = ['architecture/backlog.md'];
      const chained = chainBacklog(
        [record('a', 1, { files }), record('b', 2, { files, depends: ['a'], chained: ['a'] })],
        MILESTONES,
        DOCS,
      );
      expect(dependsOf(chained).b).toEqual([]);
      expect(chained.touched).toEqual(['b']);
    });
  });

  describe('with several repositories', () => {
    const DOCS_BY_REPO = new Map([
      ['web', ['architecture/']],
      ['api', []],
    ]);

    it('ties no tasks that share a file of two repositories', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { repositories: ['web'], files: ['README.md'] }),
          record('b', 2, { repositories: ['api'], files: ['README.md'] }),
        ],
        MILESTONES,
        DOCS_BY_REPO,
      );
      expect(dependsOf(chained)).toEqual({ a: [], b: [] });
      expect(chained.decisions).toEqual([]);
    });

    it('ties tasks that share a file of one repository, folders included, and names the narrower entry', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { repositories: ['api'], files: ['server/src/agent'] }),
          record('b', 2, { repositories: ['api'], files: ['server/src/agent/x.ts'] }),
        ],
        MILESTONES,
        DOCS_BY_REPO,
      );
      expect(dependsOf(chained).b).toEqual(['a']);
      expect(chained.decisions).toEqual(['b depends on a: both change server/src/agent/x.ts']);
    });

    it('ties a task of both repositories against a task of each with a named and an unnamed entry', () => {
      const chained = chainBacklog(
        [
          record('both', 1, { repositories: ['web', 'api'], files: ['web/README.md', 'README.md'] }),
          record('web-only', 2, { repositories: ['web'], files: ['README.md'] }),
          record('api-only', 3, { repositories: ['api'], files: ['README.md'] }),
        ],
        MILESTONES,
        DOCS_BY_REPO,
      );
      expect(dependsOf(chained)).toEqual({ both: [], 'web-only': ['both'], 'api-only': ['both'] });
      expect(chained.decisions).toEqual([
        'web-only depends on both: both change README.md',
        'api-only depends on both: both change README.md',
      ]);
    });

    it('ties a doc file of one repository that is no doc in the other', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { repositories: ['web'], files: ['architecture/x.md'] }),
          record('b', 2, { repositories: ['web'], files: ['architecture/x.md'] }),
          record('c', 3, { repositories: ['api'], files: ['architecture/x.md'] }),
          record('d', 4, { repositories: ['api'], files: ['architecture/x.md'] }),
        ],
        MILESTONES,
        DOCS_BY_REPO,
      );
      expect(dependsOf(chained)).toEqual({ a: [], b: [], c: [], d: ['c'] });
    });

    it('keeps a written dependency across repositories, and gives no edge to a started or a fix-main task', () => {
      const chained = chainBacklog(
        [
          record('a', 1, { milestoneId: 1, repositories: ['web'], files: ['a.ts'] }),
          record('b', 2, { milestoneId: 1, repositories: ['api'], files: ['README.md'], depends: ['a'] }),
          record('c', 3, {
            milestoneId: 1,
            repositories: ['web'],
            files: ['README.md'],
            runKey: 'c-1',
            status: 'running',
            runState: 'working',
          }),
          record('f', 4, { milestoneId: 1, repositories: ['web'], files: ['README.md'], fixesMain: 'web' }),
          record('d', 5, { milestoneId: 1, repositories: ['web'], files: ['README.md'] }),
        ],
        MILESTONES,
        DOCS_BY_REPO,
      );
      const depends = dependsOf(chained);
      expect(depends.b).toEqual(['a']);
      expect(depends.c).toEqual([]);
      expect(depends.f).toEqual([]);
      expect(depends.d).toEqual(['f', 'c']);
    });
  });
});
