import type { RunState } from '../states/run-state';
import {
  hasStarted,
  isEpic,
  parseSubtasks,
  readyTasks,
  shownTaskState,
  splitLine,
  runWaitNote,
  plannerWords,
  plannersInWords,
  statusLine,
  placeWaitNote,
  waitNote,
  type Subtask,
  type TaskRunState,
} from './subtask';

describe('hasStarted', () => {
  it('is false for a part that is pending, waiting or has no status', () => {
    for (const status of ['pending', 'waiting', undefined]) {
      expect(hasStarted({ status } as Pick<Subtask, 'status'>)).toBe(false);
    }
  });

  it.each(['running', 'green', 'blocked', 'merged', 'skipped'] as const)('is true for a %s part', (status) => {
    expect(hasStarted({ status })).toBe(true);
  });
});

describe('isEpic', () => {
  it('is true for a top-level run whose plan split', () => {
    expect(isEpic({ parentRunId: null, epicAt: '2026-01-01T00:00:00.000Z' })).toBe(true);
  });

  it('is false for a run with no epic mark', () => {
    expect(isEpic({ parentRunId: null, epicAt: null })).toBe(false);
    expect(isEpic({ parentRunId: null })).toBe(false);
  });

  it('is false for a subtask', () => {
    expect(isEpic({ parentRunId: 4, epicAt: '2026-01-01T00:00:00.000Z' })).toBe(false);
  });
});

describe('parseSubtasks', () => {
  it('parseSubtasks reads depends and status', () => {
    const old = JSON.stringify([{ id: 'a', title: 'A', description: '', files: ['a.ts'], proof: 'p' }]);
    expect(parseSubtasks(old)).toEqual([
      { id: 'a', title: 'A', description: '', files: ['a.ts'], proof: 'p', depends: [], status: 'waiting' },
    ]);
    expect(parseSubtasks(JSON.stringify([{ id: 'b', depends: ['a'] }]))[0]?.depends).toEqual(['a']);
    expect(parseSubtasks('not json')).toEqual([]);
  });
});

const task = (id: string, status: Subtask['status'], depends: string[] = []): Subtask => ({
  id,
  title: id,
  description: '',
  depends,
  files: [],
  proof: '',
  status,
});

describe('readyTasks', () => {
  it('lists the waiting tasks whose dependencies are merged or skipped', () => {
    const tasks = [
      task('a', 'merged'),
      task('b', 'skipped'),
      task('c', 'waiting', ['a', 'b']),
      task('d', 'waiting', ['c']),
    ];
    expect(readyTasks(tasks, 3).map((item) => item.id)).toEqual(['c']);
  });

  it('does not start a task whose dependency is only green', () => {
    expect(readyTasks([task('a', 'green'), task('b', 'waiting', ['a'])], 3)).toEqual([]);
  });

  it('stops at the free slots', () => {
    const tasks = [task('a', 'running'), task('b', 'waiting'), task('c', 'waiting'), task('d', 'waiting')];
    expect(readyTasks(tasks, 3).map((item) => item.id)).toEqual(['b', 'c']);
    expect(readyTasks(tasks, 1)).toEqual([]);
  });
});

describe('a blocked task', () => {
  it('holds back its dependents at one and two levels, and an independent task stays ready', () => {
    const tasks = [
      task('a', 'blocked'),
      task('b', 'waiting', ['a']),
      task('c', 'waiting', ['b']),
      task('d', 'waiting'),
    ];
    expect(readyTasks(tasks, 3).map((item) => item.id)).toEqual(['d']);
  });

  it('does not loop on a dependency cycle', () => {
    const tasks = [task('a', 'waiting', ['b']), task('b', 'waiting', ['a'])];
    expect(readyTasks(tasks, 3)).toEqual([]);
    expect(waitNote(tasks[0], tasks, 0)).toBe('waiting for b');
  });
});

describe('waitNote', () => {
  it('names the blocked task behind a chain', () => {
    const tasks = [task('a', 'blocked'), task('b', 'waiting', ['a']), task('c', 'waiting', ['b'])];
    expect(waitNote(tasks[1], tasks, 0)).toBe('waiting for a, which is blocked');
    expect(waitNote(tasks[2], tasks, 0)).toBe('waiting for a, which is blocked');
  });

  it('names the tasks that are not settled and never a merged one', () => {
    const tasks = [task('a', 'merged'), task('b', 'running'), task('c', 'waiting', ['a', 'b'])];
    expect(waitNote(tasks[2], tasks, 0)).toBe('waiting for b');
  });

  it('says a task that waits only for a place is waiting for a free place', () => {
    const tasks = [task('a', 'running'), task('b', 'running'), task('c', 'waiting', ['d']), task('d', 'merged')];
    expect(waitNote(tasks[2], tasks, 2)).toBe('waits for a free place: 2 of RUNS_PARALLEL');
  });
});

describe('placeWaitNote', () => {
  it('words the wait for a free place with the held places', () => {
    expect(placeWaitNote(2)).toBe('waits for a free place: 2 of RUNS_PARALLEL');
  });
});

describe('statusLine', () => {
  it('counts the merged tasks of all and the others by status', () => {
    const tasks = [
      ...['m1', 'm2', 'm3', 'm4'].map((id) => task(id, 'merged')),
      task('r1', 'running'),
      task('r2', 'running'),
      task('w', 'waiting'),
    ];
    expect(statusLine(tasks)).toBe('4/7 merged · 2 running · 1 waiting');
  });
});

describe('splitLine', () => {
  it('counts every task, the merged ones and the running ones', () => {
    const tasks = [task('a', 'merged'), task('b', 'merged'), task('c', 'running'), task('d', 'waiting')];
    expect(splitLine(tasks)).toBe('Split: 4 tasks · 2 merged · 1 running');
  });

  it('leaves the running count out when no task runs', () => {
    expect(splitLine([task('a', 'merged'), task('b', 'green')])).toBe('Split: 2 tasks · 1 merged');
  });
});

describe('shownTaskState', () => {
  const run = (state: RunState, currentStep = 'implement', rest: Partial<TaskRunState> = {}) => ({
    state,
    currentStep,
    ...rest,
  });
  const ready = { code: 'READY_TO_MERGE', message: 'ready', on: 'merge' as const };
  const person = { code: 'SPEND_LIMIT', message: 'limit', on: 'person' as const };
  const asks = { code: 'NEEDS_ANSWERS', message: 'asks', on: 'person' as const };

  it('reads the own run of the task, not the stored status', () => {
    expect(shownTaskState(task('a', 'blocked'), run('working'))).toBe('running');
    expect(shownTaskState(task('a', 'running'), run('failed'))).toBe('blocked');
    expect(shownTaskState(task('a', 'running'), run('stopped'))).toBe('blocked');
    expect(shownTaskState(task('a', 'running'), run('waiting', 'implement', { stateReason: ready }))).toBe('green');
    expect(shownTaskState(task('a', 'running'), run('waiting', 'implement', { stateReason: person }))).toBe('blocked');
    expect(shownTaskState(task('a', 'running'), run('done', 'merge', { outcome: 'merged' }))).toBe('merged');
    expect(shownTaskState(task('a', 'running'), run('done', 'merge', { outcome: 'closed' }))).toBe('blocked');
    expect(shownTaskState(task('a', 'blocked'), run('waiting', 'requirements', { stateReason: asks }))).toBe('waiting');
  });

  it('keeps what the parent closed, and waits without a run', () => {
    expect(shownTaskState(task('a', 'merged'), run('working'))).toBe('merged');
    expect(shownTaskState(task('a', 'skipped'), run('failed'))).toBe('skipped');
    expect(shownTaskState(task('a', 'running'))).toBe('waiting');
  });
});

describe('runWaitNote', () => {
  const task = { id: 'git-retry' };
  const waiting = (code: string, message: string, extra = {}) => ({
    state: 'waiting' as const,
    stateReason: { code, message, ...extra },
  });

  it('names what a task waits for in its needs', () => {
    expect(runWaitNote(task, waiting('SUBTASK_WAITING', 'waiting for http-retry: withHostRetries'))).toBe(
      'git-retry waits for http-retry: withHostRetries',
    );
  });

  it('says a question or a hand-back is with the planner of the parent', () => {
    expect(runWaitNote(task, waiting('ASKS_PLANNER', 'plan asks the planner of the parent: which format?'))).toBe(
      'git-retry asks the planner of the parent: which format?',
    );
    expect(
      runWaitNote(task, waiting('ASKS_PLANNER', 'implement asks the planner of the parent: hands back: the cache')),
    ).toBe('git-retry asks the planner of the parent: hands back: the cache');
    expect(runWaitNote(task, waiting('ASKS_PLANNER', 'implement is waiting for the planner: which format?'))).toBe(
      'git-retry asks its own planner: which format?',
    );
    expect(runWaitNote(task, waiting('ASKS_PLANNER', 'implement is waiting for the planner'))).toBe(
      'git-retry asks its own planner',
    );
  });

  it('names the planner the stored words say holds the question', () => {
    expect(runWaitNote(task, waiting('ASKS_PLANNER', "waiting for the epic's planner"))).toBe(
      "git-retry asks the planner of the parent: waiting for the epic's planner",
    );
    expect(runWaitNote(task, waiting('ASKS_PLANNER', 'waiting for the backlog planner'))).toBe(
      "git-retry asks the backlog's planner",
    );
    expect(runWaitNote(task, waiting('ASKS_PLANNER', plannerWords(['epic', 'backlog'])))).toBe(
      "git-retry asks the planner of the parent and the backlog's planner",
    );
  });

  it('says a task whose question a person holds waits for a person', () => {
    expect(runWaitNote(task, waiting('NEEDS_ANSWERS', 'waiting for a person'))).toBe('git-retry waits for a person');
  });

  it('reads back the planners its own words name, and the epic for any other words', () => {
    expect(plannersInWords(plannerWords(['backlog']))).toEqual(['backlog']);
    expect(plannersInWords(plannerWords(['epic', 'backlog']))).toEqual(['epic', 'backlog']);
    expect(plannersInWords('plan asks the planner of the parent: the backlog planner may know')).toEqual(['epic']);
  });

  it('gives an agent limit and a host outage their next try', () => {
    const limit = { runtime: 'x', resumesAt: '2026-11-20T10:00:00Z' };
    expect(runWaitNote(task, waiting('RUNTIME_LIMIT', 'limit', { limit }))).toBe(
      'git-retry waits for the agent limit; next try at 2026-11-20T10:00:00Z',
    );
    expect(runWaitNote(task, waiting('HOST_UNAVAILABLE', 'down', { retryAt: '2026-11-20T11:00:00Z' }))).toBe(
      'git-retry waits for the code host; next try at 2026-11-20T11:00:00Z',
    );
  });

  it('says nothing for a run that does not wait', () => {
    expect(
      runWaitNote(task, { state: 'working', stateReason: { code: 'ASKS_PLANNER', message: 'x' } }),
    ).toBeUndefined();
    expect(runWaitNote(task, waiting('SUBTASKS_RUNNING', '1 running'))).toBeUndefined();
  });
});
