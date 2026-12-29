import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';
import {
  backlogTasks,
  candidates,
  dependencyWait,
  filesWait,
  mainReadWait,
  mainWait,
  mayStart,
  repositoriesOf,
  startWait,
  taskWait,
  type MainReading,
} from './task-readiness';
import type { TaskRunState } from '../../../contract/steps/subtask';

function record(slug: string, overrides: Partial<BacklogTaskRecord> = {}): BacklogTaskRecord {
  return {
    key: slug,
    attachmentsOwner: null,
    backlogId: 1,
    milestoneId: 1,
    slug,
    title: slug,
    description: `Do ${slug}`,
    repositories: ['web'],
    covers: [],
    depends: [],
    files: [`${slug}.ts`],
    proof: ['a.spec.ts', 'b.spec.ts'],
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
    position: 1,
    createdAt: '2026-11-12T10:00:00Z',
    ...overrides,
  };
}

const ACTIVE = new Set([1]);
const NO_RUNS = new Map<string, TaskRunState>();

function tasksOf(records: BacklogTaskRecord[], runs = NO_RUNS) {
  return backlogTasks(records, ACTIVE, runs);
}

describe('candidates', () => {
  it('keeps plan order and holds a task until its dependencies are merged', () => {
    const tasks = tasksOf([
      record('a'),
      record('b', { depends: ['a'] }),
      record('c'),
      record('d', { depends: ['x'], status: 'merged' }),
    ]);
    expect(candidates(tasks).map((task) => task.id)).toEqual(['a', 'c']);
    const after = tasksOf([record('a', { status: 'merged' }), record('b', { depends: ['a'] })]);
    expect(candidates(after).map((task) => task.id)).toEqual(['b']);
  });

  it('puts nothing behind a blocked task and counts a skipped one as settled', () => {
    const runs = new Map<string, TaskRunState>([
      ['a-1', { state: 'failed', stateReason: null, outcome: null, currentStep: 'implement' }],
    ]);
    const blocked = tasksOf(
      [record('a', { runKey: 'a-1' }), record('b', { depends: ['a'] }), record('c', { depends: ['b'] })],
      runs,
    );
    expect(blocked[0]?.status).toBe('blocked');
    expect(candidates(blocked)).toEqual([]);
    const skipped = tasksOf([record('a', { status: 'skipped' }), record('b', { depends: ['a'] })]);
    expect(candidates(skipped).map((task) => task.id)).toEqual(['b']);
  });

  it('takes only tasks of an active milestone or run now, and none that has a run key', () => {
    const tasks = tasksOf([
      record('active'),
      record('proposed', { milestoneId: 2 }),
      record('item', { milestoneId: null }),
      record('now', { milestoneId: null, runNow: true }),
      record('started', { runKey: 'started-1' }),
    ]);
    expect(candidates(tasks).map((task) => task.id)).toEqual(['active', 'now']);
  });

  it('leaves out a ready task that names no file', () => {
    const tasks = tasksOf([record('bare', { files: [] }), record('named')]);
    expect(candidates(tasks).map((task) => task.id)).toEqual(['named']);
  });

  it('expands a requirement a task depends on to the tasks that cover it', () => {
    const records = [
      record('a', { covers: ['M1.R1'] }),
      record('b', { covers: ['M1.R1'], status: 'merged' }),
      record('c', { depends: ['M1.R1'] }),
    ];
    expect(candidates(tasksOf(records)).map((task) => task.id)).toEqual(['a']);
    const settled = [{ ...records[0], status: 'merged' as const }, ...records.slice(1)];
    expect(candidates(tasksOf(settled)).map((task) => task.id)).toEqual(['c']);
  });

  it('shows a task with a run by that run and keeps a merged task merged', () => {
    const runs = new Map<string, TaskRunState>([
      ['a-1', { state: 'working', stateReason: null, outcome: null, currentStep: 'implement' }],
    ]);
    const [running, merged] = tasksOf(
      [record('a', { runKey: 'a-1' }), record('b', { status: 'merged', runKey: 'b-1' })],
      runs,
    );
    expect([running?.status, merged?.status]).toEqual(['running', 'merged']);
  });
});

describe('mainWait', () => {
  const tasks = tasksOf([
    record('a'),
    record('b', { repositories: ['server'] }),
    record('c', { repositories: ['web', 'server'] }),
  ]);

  it('does not hold a task for a red, pending, unreadable or no-CI main', () => {
    expect(mainWait(tasks[0], tasks)).toBeNull();
    expect(mainWait(tasks[1], tasks)).toBeNull();
    expect(mainWait(tasks[2], tasks)).toBeNull();
  });

  it('lets a fixes_main task start on its red main and holds every other task of that repository', () => {
    const list = tasksOf([
      record('fix', { fixesMain: 'web' }),
      record('other'),
      record('apart', { repositories: ['server'] }),
    ]);
    expect(mainWait(list[0], list)).toBeNull();
    expect(mainWait(list[1], list)).toBe('waits for fix, which fixes the main of web');
    expect(mainWait(list[2], list)).toBeNull();
  });

  it('no task waits for a task that tunes the checks of its repository', () => {
    const list = tasksOf([record('tune', { tunesChecks: 'web' }), record('later')]);
    expect(mainWait(list[1], list)).toBeNull();
    expect(startWait(list[1], list)).toBeNull();
  });

  it('stops holding for a fixes_main task once it is merged or skipped', () => {
    const list = tasksOf([record('fix', { fixesMain: 'web', status: 'merged' }), record('other')]);
    expect(mainWait(list[1], list)).toBeNull();
  });
});

describe('mainReadWait', () => {
  const list = tasksOf([record('own'), record('fix', { fixesMain: 'web' })]);
  const unreadable: MainReading = { state: 'unreadable', note: 'host did not answer; next try at 10:05' };

  it('words the wait for a main that could not be read, with the reason', () => {
    expect(mainReadWait(list[0], new Map([['web', unreadable]]))).toBe(
      'waits to read the main of web: host did not answer; next try at 10:05',
    );
  });

  it('says nothing for a main that reads red, pending, green or with no CI', () => {
    for (const state of ['red', 'pending', 'green', 'none'] as const) {
      expect(mainReadWait(list[0], new Map([['web', { state }]]))).toBeNull();
    }
  });

  it('does not ask the repository the task itself fixes', () => {
    expect(mainReadWait(list[1], new Map([['web', unreadable]]))).toBeNull();
  });
});

describe('startWait', () => {
  const list = tasksOf([record('now', { runNow: true }), record('own'), record('fix', { fixesMain: 'web' })]);

  it('is null for a task the owner runs now, also with a fixer', () => {
    expect(startWait(list[0], list)).toBeNull();
  });

  it('equals mainWait for any other task', () => {
    expect(startWait(list[1], list)).toBe(mainWait(list[1], list));
    expect(startWait(list[2], list)).toBe(mainWait(list[2], list));
    expect(startWait(list[1], list)).toBe('waits for fix, which fixes the main of web');
  });
});

describe('dependencyWait', () => {
  it('says nothing for a task that waits for no one', () => {
    const [only] = tasksOf([record('a')]);
    expect(dependencyWait(only, [only])).toBeNull();
  });

  it('names the tasks a task waits for, and the blocked task behind it', () => {
    const runs = new Map<string, TaskRunState>([
      ['a-1', { state: 'failed', stateReason: null, outcome: null, currentStep: 'implement' }],
    ]);
    const list = tasksOf(
      [record('a', { runKey: 'a-1' }), record('b', { depends: ['a'] }), record('c'), record('d', { depends: ['c'] })],
      runs,
    );
    expect(dependencyWait(list[1], list)).toBe('waiting for a, which is blocked');
    expect(dependencyWait(list[3], list)).toBe('waiting for c');
  });

  it('names a requirement as its tasks, also when no task covers it yet', () => {
    const list = tasksOf([
      record('a', { covers: ['M3.R1'] }),
      record('b', { depends: ['M3.R1', 'a'] }),
      record('c', { depends: ['M3.R2'] }),
    ]);
    expect(dependencyWait(list[1], list)).toBe("waits for M3.R1's tasks");
    expect(dependencyWait(list[2], list)).toBe("waits for M3.R2's tasks");
  });
});

describe('taskWait', () => {
  const red = new Map<string, MainReading>([['web', { state: 'red' }]]);

  it('gives the words of the dependency, then those of the fix of main, and nothing for a red main with no fix', () => {
    const list = tasksOf([record('fix', { fixesMain: 'web' }), record('a', { depends: ['fix'] }), record('b')]);
    expect(taskWait(list[1], list, red)).toBe('waiting for fix');
    expect(taskWait(list[2], list, red)).toBe('waits for fix, which fixes the main of web');
    const merged = tasksOf([record('fix', { fixesMain: 'web', status: 'merged' }), record('b')]);
    expect(taskWait(merged[1], merged, red)).toBeNull();
  });

  it('holds a task for a main that could not be read', () => {
    const list = tasksOf([record('b')]);
    const unreadable = new Map<string, MainReading>([['web', { state: 'unreadable', note: 'next try at 10:05' }]]);
    expect(taskWait(list[0], list, unreadable)).toBe('waits to read the main of web: next try at 10:05');
  });
});

describe('mayStart and filesWait', () => {
  it('lets a task start in an active milestone or when run now, and in no other place', () => {
    expect(mayStart({ runNow: false, milestoneId: 1 }, ACTIVE)).toBe(true);
    expect(mayStart({ runNow: true, milestoneId: null }, ACTIVE)).toBe(true);
    expect(mayStart({ runNow: false, milestoneId: 2 }, ACTIVE)).toBe(false);
    expect(mayStart({ runNow: false, milestoneId: null }, ACTIVE)).toBe(false);
  });

  it('words the wait of a task with no file, and says nothing for one that names files', () => {
    const [bare, named] = tasksOf([record('bare', { files: [] }), record('named')]);
    expect(filesWait(bare)).toBe('waits for its files');
    expect(filesWait(named)).toBeNull();
  });
});

describe('repositoriesOf', () => {
  it('lists each repository of the tasks once', () => {
    const list = tasksOf([record('a'), record('b', { repositories: ['web', 'server'] })]);
    expect(repositoriesOf(list)).toEqual(['web', 'server']);
  });
});

describe('requirement cycles', () => {
  const a = record('a', { covers: ['M1.R1'], depends: ['M1.R2'] });
  const b = record('b', { covers: ['M1.R2'], depends: ['M1.R1'] });

  it('does not make a task wait for the requirement it covers itself', () => {
    const tasks = tasksOf([record('a', { covers: ['M1.R1'], depends: ['M1.R1'] })]);
    expect(tasks[0].depends).toEqual([]);
    expect(candidates(tasks).map((task) => task.id)).toEqual(['a']);
  });

  it('names a stored cycle on each of its tasks and starts none of them', () => {
    const tasks = tasksOf([a, b]);
    expect(dependencyWait(tasks[0], tasks)).toBe('waits in a cycle: a -> M1.R2 (b) -> M1.R1 (a)');
    expect(dependencyWait(tasks[1], tasks)).toBe('waits in a cycle: b -> M1.R1 (a) -> M1.R2 (b)');
    expect(candidates(tasks)).toEqual([]);
  });

  it('keeps a task waiting for a requirement that no task covers', () => {
    const tasks = tasksOf([record('a', { depends: ['M1.R3'] })]);
    expect(dependencyWait(tasks[0], tasks)).toBe("waits for M1.R3's tasks");
  });
});

describe('the hold for the planner to read a merge', () => {
  const merged = record('a', { status: 'merged' });
  const records = [merged, record('b', { depends: ['a'] }), record('c')];

  it('holds a dependent of a merged task whose merge event is unread, and no other task', () => {
    const tasks = backlogTasks(records, ACTIVE, NO_RUNS, new Set(['a']));
    expect(candidates(tasks).map((task) => task.id)).toEqual(['c']);
    expect(dependencyWait(tasks[1], tasks)).toBe('waits for the planner to read the merge of a');
    expect(dependencyWait(tasks[2], tasks)).toBeNull();
  });

  it('holds nothing for a merged task with no unread merge event', () => {
    const tasks = backlogTasks(records, ACTIVE, NO_RUNS);
    expect(candidates(tasks).map((task) => task.id)).toEqual(['b', 'c']);
    expect(dependencyWait(tasks[1], tasks)).toBeNull();
  });

  it('holds a task that depends on the merged task through a requirement it covers', () => {
    const covered = [record('a', { status: 'merged', covers: ['M1.R1'] }), record('b', { depends: ['M1.R1'] })];
    const tasks = backlogTasks(covered, ACTIVE, NO_RUNS, new Set(['a']));
    expect(candidates(tasks)).toEqual([]);
  });
});

describe('a task whose repositories were marked read only', () => {
  const startable = (list: ReturnType<typeof backlogTasks>) =>
    candidates(list)
      .filter((task) => startWait(task, list) === null)
      .map((task) => task.id);

  it('does not start, with the reason, also when a person asked to run it', () => {
    const list = backlogTasks(
      [record('locked', { repositories: ['server'] }), record('asked', { repositories: ['server'], runNow: true })],
      ACTIVE,
      NO_RUNS,
      new Set(),
      ['server'],
    );
    expect(startWait(list[0], list)).toBe('every repository of this task is read only');
    expect(startWait(list[1], list)).toBe('every repository of this task is read only');
    expect(startable(list)).toEqual([]);
  });

  it('still starts a task that names one written repository beside a read only one', () => {
    const list = backlogTasks([record('mixed', { repositories: ['web', 'server'] })], ACTIVE, NO_RUNS, new Set(), [
      'server',
    ]);
    expect(startWait(list[0], list)).toBeNull();
    expect(startable(list)).toEqual(['mixed']);
  });
});
