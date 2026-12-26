import type { RunEntity } from './entities';
import { inOperation, onOperationEnd, type OperationReport } from '../core/runtime/operation';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import { STOP_NOTE } from '../contract/states/run-state';
import { stoppedWords } from '../contract/states/state-words';
import { waitOrFail } from '../contract/states/waits';
import {
  clearEpic,
  inStatusChange,
  liveState as readLive,
  markEpic,
  startWaitColumns,
  stateColumns,
  stateOfStatus,
  storedState as readStored,
  unseenStartWait,
  WRITTEN_WHOLE,
  writeOpenItemState,
  writeRunState,
} from './run-state';

type Row = Parameters<typeof readStored>[0];

/** A row as its writer stores it: a row given with no state column has the state its status and reason give. */
function written<T extends Row>(row: T): T {
  return row.state === undefined ? { ...row, ...stateOfStatus(row) } : row;
}

const storedState = (row: Row) => readStored(written(row));
const liveState = (row: Row, live: Parameters<typeof readLive>[1]) => readLive(written(row), live);

const GOLDEN_DIR = join(__dirname, '..', 'testing', 'golden');

/** Every status and step the goldens record for a run. */
function goldenRuns(): { status: string; currentStep: string }[] {
  const found = new Map<string, { status: string; currentStep: string }>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.status === 'string' && typeof record.currentStep === 'string') {
      found.set(`${record.status}/${record.currentStep}`, { status: record.status, currentStep: record.currentStep });
    }
    Object.values(record).forEach(walk);
  };
  for (const name of readdirSync(GOLDEN_DIR).filter((file) => file.endsWith('.json'))) {
    walk(JSON.parse(readFileSync(join(GOLDEN_DIR, name), 'utf8')));
  }
  return [...found.values()];
}

/** The state a row with no reason and no merge outcome gets: a done run with no outcome waits on its merge. */
const STATE_OF_STATUS: Record<string, string> = {
  waiting: 'waiting',
  running: 'working',
  failed: 'failed',
  done: 'waiting',
};

/** The state columns of a row once its writer has stored the state of these open-item facts. */
function columnsOf(
  run: { status: string; [column: string]: unknown },
  facts: Parameters<typeof writeOpenItemState>[1],
) {
  const held = { state: null, stateReason: null, ...run } as Parameters<typeof writeOpenItemState>[0];
  writeOpenItemState(held, facts);
  return { state: held.state, stateReason: held.stateReason };
}

/** What a row says once its writer stored the state its status and reason give, with no facts. */
function rowState(row: Parameters<typeof stateOfStatus>[0]) {
  return storedState({ ...row, ...stateOfStatus(row) });
}

const implementReturned = { status: 'waiting', currentStep: 'implement', attemptsReview: 1 };

/** The state columns a writer that ends a run with `status` and `code` stores, through the one door. */
function writtenColumns(status: string, code?: string) {
  return stateColumns(
    { currentStep: 'implement', ownerInstance: null, activeAttempt: null },
    { status, reason: code ? { code, message: 'm' } : undefined },
  );
}

describe('deriveState', () => {
  it('maps every status and step the goldens record', () => {
    const runs = goldenRuns();
    expect(runs.length).toBeGreaterThan(20);
    for (const run of runs) {
      expect({ run, state: storedState(run).state }).toEqual({ run, state: STATE_OF_STATUS[run.status] });
    }
  });

  it('shows a run that waits for a provider limit as waiting on something outside, with its reason and when it goes on', () => {
    const limit = { runtime: 'claude', resumesAt: '2026-11-08T21:51:00.000Z' };
    const stateReason = JSON.stringify({
      code: ERROR_CODES.RUNTIME_LIMIT,
      message: 'Claude hit its usage limit.',
      limit,
    });
    expect(storedState({ status: 'waiting', stateReason })).toEqual({
      state: 'waiting',
      reason: { code: ERROR_CODES.RUNTIME_LIMIT, message: 'Claude hit its usage limit.', on: 'outside', limit },
      outcome: null,
    });
  });

  it('keeps an idle run waiting on a person with no reason, and a run with open questions waiting', () => {
    expect(storedState({ status: 'waiting' })).toEqual({ state: 'waiting', reason: null, outcome: null });
    expect(
      storedState({ status: 'waiting', ...columnsOf({ status: 'waiting' }, { needsAnswers: true }) }),
    ).toMatchObject({
      state: 'waiting',
      reason: { code: 'NEEDS_ANSWERS', on: 'person' },
    });
  });

  it('keeps the stored STALLED reason on a waiting run, waiting on its planner', () => {
    const run = { status: 'waiting', currentStep: 'implement', stateReason: null } as RunEntity;
    writeRunState(run, { status: 'waiting', reason: { code: REASON.stalled, message: 'Stalled' } });
    expect(run.state).toBe('waiting');
    expect(storedState(run).reason).toEqual({ code: 'STALLED', message: 'Stalled', on: 'planner' });
  });

  it('keeps a stored SAME_INPUT reason on a waiting run with its message, waiting on the planner', () => {
    const reason = {
      code: REASON.sameInput,
      message: 'Not started again: same input as visit 2; asked the planner of this run',
    };
    expect(storedState({ status: 'waiting', stateReason: JSON.stringify(reason) })).toEqual({
      state: 'waiting',
      reason: { ...reason, on: 'planner' },
      outcome: null,
    });
  });

  it('calls a return to implement waiting with the reason RETURNED', () => {
    expect(storedState({ ...implementReturned, ...columnsOf(implementReturned, {}) })).toEqual({
      state: 'waiting',
      reason: { code: REASON.returned, message: 'returned to implement', on: 'person' },
      outcome: null,
    });
  });

  it('derives queued, stopping and stopped from the facts and the stored Stop', () => {
    expect(liveState({ status: 'waiting' }, { queued: true })).toMatchObject({
      state: 'waiting',
      reason: { code: REASON.queued, on: 'place' },
    });
    expect(liveState({ status: 'running' }, { stopping: true })).toMatchObject({
      state: 'working',
      reason: { code: REASON.stopping },
    });
    const stopped = JSON.stringify({ code: REASON.stopped, message: 'stopped', by: 'ann' });
    expect(storedState({ status: 'failed', stateReason: stopped }).state).toBe('stopped');
    expect(storedState({ status: 'stopped', stateReason: stopped }).state).toBe('stopped');
    expect(storedState({ status: 'failed' }).state).toBe('failed');
  });

  it('says who stopped a run and what starts it again, from any status that stores the stop', () => {
    const stored = JSON.stringify({ code: REASON.stopped, message: STOP_NOTE, by: 'ann' });
    for (const status of ['failed', 'stopped']) {
      const { reason } = storedState({ status, stateReason: stored });
      expect(reason).toMatchObject({ code: REASON.stopped, by: 'ann', message: stoppedWords('ann') });
    }
    expect(
      storedState({ status: 'failed', stateReason: JSON.stringify({ code: REASON.stopped, message: 'x' }) }).reason
        ?.message,
    ).toBe(stoppedWords());
  });

  it('gives a running run the live words of an agent that waits for a place, and Stop wins over them', () => {
    const message = 'Waiting for a free agent place (4 of 4 busy)';
    const wait = { code: REASON.agentPlace, message };
    const columns = startWaitColumns(wait);
    expect(columns).toEqual({ state: 'waiting', stateReason: JSON.stringify({ on: 'place', ...wait }) });
    expect(storedState({ status: 'running', ...columns })).toEqual({
      state: 'waiting',
      reason: { ...wait, on: 'place' },
      outcome: null,
    });
    expect(liveState({ status: 'running', state: 'working', stateReason: null }, { stopping: true })).toMatchObject({
      state: 'working',
      reason: { code: REASON.stopping },
    });
    expect(startWaitColumns(null)).toEqual({ state: 'working', stateReason: null });
  });

  it('gives only the start wait columns the row does not show yet', () => {
    const wait = startWaitColumns({ code: REASON.agentPlace, message: 'Waiting for a free agent place (4 of 4 busy)' });
    const none = startWaitColumns(null);
    expect(unseenStartWait(none, wait)).toEqual({ state: 'waiting', stateReason: wait.stateReason });
    expect(unseenStartWait(wait, none)).toEqual({ state: 'working', stateReason: null });
    expect(unseenStartWait({ state: 'waiting', stateReason: null }, none)).toEqual({ state: 'working' });
    expect(unseenStartWait(wait, wait)).toEqual({});
  });

  it('reads every row a writer stores as one of the five states, with what it waits on or how it ended', () => {
    const view = (status: string, code?: string, mergeOutcome?: string) => {
      const derived = rowState({ status, stateReason: code ? reasonOf(code) : null, mergeOutcome });
      return { state: derived.state, on: derived.reason?.on, outcome: derived.outcome };
    };
    expect(view('running')).toEqual({ state: 'working', on: undefined, outcome: null });
    expect(view('running', REASON.agentPlace)).toEqual({ state: 'waiting', on: 'place', outcome: null });
    expect(view('running', REASON.serverPause)).toEqual({ state: 'waiting', on: 'place', outcome: null });
    expect(view('waiting', ERROR_CODES.DISK_LOW)).toEqual({ state: 'waiting', on: 'outside', outcome: null });
    expect(view('failed', ERROR_CODES.STEP_FAILED)).toEqual({ state: 'failed', on: undefined, outcome: null });
    expect(view('failed', REASON.checkFailed)).toEqual({ state: 'failed', on: undefined, outcome: null });
    expect(view('stopped', REASON.stopped)).toMatchObject({ state: 'stopped' });
    expect(view('failed', ERROR_CODES.STEP_FAILED)).toMatchObject({ state: 'failed' });
    expect(view('failed', REASON.stopped)).toMatchObject({ state: 'stopped' });
    expect(view('done', REASON.skipped)).toEqual({ state: 'done', on: undefined, outcome: 'skipped' });
    expect(view('done')).toEqual({ state: 'waiting', on: 'merge', outcome: null });
    expect(view('done', undefined, JSON.stringify({ merged: {} }))).toEqual({
      state: 'done',
      on: undefined,
      outcome: 'merged',
    });
    expect(view('done', undefined, JSON.stringify({ closed: { repo: 'r', by: null, at: 'a' } }))).toMatchObject({
      state: 'done',
      outcome: 'closed',
    });
  });
});

describe('deriveState of a done run', () => {
  const merged = JSON.stringify({ merged: { 'acme/demo': { sha: 'abc', by: 'ada', at: '2026-05-01T10:00:00Z' } } });
  const closed = JSON.stringify({ closed: { repo: 'acme/demo', by: 'grace', at: '2026-05-02T08:00:00Z' } });
  const note = JSON.stringify({ code: REASON.mergeWatchUnavailable, message: 'cannot read' });

  it('waits on its merge while the merge request waits, done as merged or closed once the outcome is stored', () => {
    expect(storedState({ status: 'done' })).toMatchObject({ state: 'waiting', reason: { on: 'merge' }, outcome: null });
    expect(storedState({ status: 'done', mergeOutcome: merged })).toMatchObject({ state: 'done', outcome: 'merged' });
    expect(storedState({ status: 'done', mergeOutcome: closed })).toMatchObject({ state: 'done', outcome: 'closed' });
  });

  it('shows the stored note of a run that waits on its merge', () => {
    expect(storedState({ status: 'done', stateReason: note }).reason).toMatchObject({
      code: REASON.mergeWatchUnavailable,
      on: 'merge',
    });
  });

  it('writes the outcome with the state, keeps it while done, and clears it when the run leaves done', () => {
    const outcome = { closed: { repo: 'acme/demo', by: null, at: '2026-05-02T08:00:00Z' } };
    const row = { currentStep: 'done', ownerInstance: null, activeAttempt: null, mergeOutcome: null, doneAt: null };
    const settled = stateColumns(row, { status: 'done', merge: outcome, doneAt: '2026-05-01T00:00:00Z' });
    expect(settled).toMatchObject({ state: 'done', doneAt: '2026-05-01T00:00:00Z' });
    expect(JSON.parse(settled.mergeOutcome!)).toEqual(outcome);

    expect(stateColumns({ ...row, ...settled }, { status: 'done' })).toMatchObject({
      state: 'done',
      mergeOutcome: settled.mergeOutcome,
      doneAt: settled.doneAt,
    });
    expect(stateColumns({ ...row, ...settled }, { status: 'running' })).toMatchObject({
      state: 'working',
      mergeOutcome: null,
      doneAt: null,
    });
  });

  it('sets endedAt once when the run is done or failed, keeps it, and clears it when the run leaves', () => {
    const row = { currentStep: 'implement', ownerInstance: null, activeAttempt: null, endedAt: null };
    const at = '2026-05-03T00:00:00Z';
    expect(stateColumns(row, { status: 'done', doneAt: '2026-05-01T00:00:00Z', at }).endedAt).toBe(
      '2026-05-01T00:00:00Z',
    );
    const failed = stateColumns(row, { status: 'failed', at });
    expect(failed.endedAt).toBe(at);
    const kept = stateColumns({ ...row, endedAt: failed.endedAt }, { status: 'failed', at: '2026-06-01T00:00:00Z' });
    expect(kept.endedAt).toBe(at);
    expect(stateColumns({ ...row, endedAt: at }, { status: 'running', at }).endedAt).toBeNull();
  });

  it('stamps a stopped reason with the time of its Stop, keeps it while the stop is written again, and leaves endedAt out', () => {
    const row = { currentStep: 'implement', ownerInstance: null, activeAttempt: null, endedAt: null };
    const reason = { code: REASON.stopped, message: stoppedWords() };
    const stop = stateColumns(row, { status: 'stopped', reason, at: '2026-05-03T00:00:00Z' });
    expect(JSON.parse(stop.stateReason ?? '{}')).toMatchObject({ since: '2026-05-03T00:00:00Z' });
    expect(stop.endedAt).toBeNull();
    const again = stateColumns(
      { ...row, stateReason: stop.stateReason },
      { status: 'stopped', reason, at: '2026-05-04T00:00:00Z' },
    );
    expect(JSON.parse(again.stateReason ?? '{}')).toMatchObject({ since: '2026-05-03T00:00:00Z' });
  });

  it('clears the final figures when the run leaves done, and leaves the column out of a done write', () => {
    const row = { currentStep: 'done', ownerInstance: null, activeAttempt: null };
    for (const status of ['waiting', 'running'] as const) {
      expect(stateColumns(row, { status })).toMatchObject({ finalFigures: null });
    }
    expect(stateColumns(row, { status: 'done' })).not.toHaveProperty('finalFigures');
  });
});

describe('writeRunState', () => {
  it('writes the status with its state, and frees the owner', () => {
    const run = {
      key: 'run-1',
      status: 'running',
      currentStep: 'implement',
      ownerPid: 7,
      ownerInstance: 'a',
      activeAttempt: 'b',
      state: 'working',
      stateReason: null,
    };

    writeRunState(run, { status: 'failed', reason: { code: REASON.checkFailed, message: 'again' } });

    expect(run).toMatchObject({
      status: 'failed',
      currentStep: 'implement',
      ownerPid: null,
      ownerInstance: 'a',
      activeAttempt: 'b',
      state: 'failed',
      stateReason: JSON.stringify({ code: 'CHECK_FAILED', message: 'again' }),
    });
  });

  it('accepts the status stopped, with the stopped words of the person who stopped it', () => {
    const run = { status: 'running', currentStep: 'implement', ownerInstance: 'a', activeAttempt: 'b' } as RunEntity;

    writeRunState(run, { status: 'stopped', reason: { code: REASON.stopped, message: 'x', by: 'ann' } });

    expect(run).toMatchObject({ status: 'stopped', state: 'stopped', ownerPid: null });
    expect(storedState(run).reason).toMatchObject({ by: 'ann', message: stoppedWords('ann') });
  });

  it('keeps the step unless the change names one', () => {
    const base = { currentStep: 'plan', ownerInstance: null, activeAttempt: null };

    expect(stateColumns(base, { status: 'waiting' }).currentStep).toBe('plan');
    expect(stateColumns(base, { status: 'waiting', currentStep: 'implement' }).currentStep).toBe('implement');
  });
});

describe('the operations of a status write', () => {
  const run = (key: string) => ({
    key,
    status: 'running',
    currentStep: 'plan',
    ownerInstance: 'a',
    activeAttempt: 'b',
  });
  let reports: OperationReport[];
  let stop: () => void;

  beforeEach(() => {
    reports = [];
    stop = onOperationEnd((report) => reports.push(report));
  });

  afterEach(() => stop());

  it('runs what inStatusChange is given inside a status change that lists the run', async () => {
    await inStatusChange('run-7', () => Promise.resolve());
    expect(reports).toMatchObject([{ kind: 'status change', name: 'status change', changed: ['run-7'] }]);
  });

  it('adds the key of a run it writes to the pass that is open', async () => {
    await inOperation({ kind: 'pass', name: 'a pass' }, () => {
      writeRunState(run('run-3') as RunEntity, { status: 'waiting' });
      return Promise.resolve();
    });
    expect(reports).toMatchObject([{ kind: 'pass', name: 'a pass', changed: ['run-3'] }]);
  });
});

describe('deriveState of a split run between passes', () => {
  const reason = (code: string) => JSON.stringify({ code, message: '1/2 merged · 1 running' });

  it.each([ERROR_CODES.SUBTASKS_RUNNING, ERROR_CODES.SUBTASK_WAITING])('a waiting run with %s is waiting', (code) => {
    expect(storedState({ status: 'waiting', stateReason: reason(code) })).toMatchObject({
      state: 'waiting',
      reason: { code },
    });
  });

  it('keeps SUBTASK_BLOCKED for a run that waits on its children', () => {
    expect(storedState({ ...writtenColumns('waiting', ERROR_CODES.SUBTASK_BLOCKED) })).toMatchObject({
      state: 'waiting',
      reason: { code: ERROR_CODES.SUBTASK_BLOCKED, on: 'run' },
    });
  });

  it('keeps PARENT_TREE_CONFLICT for a run that its planner holds', () => {
    expect(storedState({ ...writtenColumns('waiting', ERROR_CODES.PARENT_TREE_CONFLICT) })).toMatchObject({
      state: 'waiting',
      reason: { code: ERROR_CODES.PARENT_TREE_CONFLICT, on: 'planner' },
    });
  });
});

describe('deriveState of a run with a next try', () => {
  const retryAt = '2026-11-12T14:05:00.000Z';
  const stored = (code: string) => JSON.stringify({ code, message: 'did not answer', retryAt });

  it.each([ERROR_CODES.HOST_UNAVAILABLE, ERROR_CODES.CI_NOT_STARTED, ERROR_CODES.DOCKER_UNAVAILABLE])(
    'a waiting run with %s is waiting',
    (code) => {
      expect(storedState({ status: 'waiting', stateReason: stored(code) })).toEqual({
        state: 'waiting',
        reason: { code, message: 'did not answer', on: 'outside', retryAt },
        outcome: null,
      });
    },
  );

  it('keeps a refused start with the host wait it was set with, and has no such key without it', () => {
    const withIt = JSON.stringify({ code: ERROR_CODES.HOST_UNAVAILABLE, message: 'down', retryAt, refusedStart: true });
    expect(storedState({ status: 'waiting', stateReason: withIt }).reason).toEqual({
      code: ERROR_CODES.HOST_UNAVAILABLE,
      message: 'down',
      on: 'outside',
      retryAt,
      refusedStart: true,
    });
    expect(
      storedState({ status: 'waiting', stateReason: stored(ERROR_CODES.HOST_UNAVAILABLE) }).reason,
    ).not.toHaveProperty('refusedStart');
  });

  it('keeps the next try through a write', () => {
    const run = {
      status: 'running',
      currentStep: 'pipeline',
      ownerPid: 1,
      ownerInstance: 'a',
      activeAttempt: 'x',
    } as Parameters<typeof writeRunState>[0];
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'did not answer', retryAt },
    });
    expect(run.state).toBe('waiting');
    expect(storedState({ status: run.status, stateReason: run.stateReason }).reason?.retryAt).toBe(retryAt);
  });
});

describe('deriveState of a stop that a person must clear', () => {
  it.each([
    [REASON.loopLimit, 'planner'],
    [ERROR_CODES.SPEND_LIMIT, 'person'],
    [ERROR_CODES.PIPELINE_UNFIXED, 'person'],
  ])('keeps the stored %s as a wait on %s', (code, on) => {
    expect(storedState({ ...writtenColumns('waiting', code) })).toMatchObject({
      state: 'waiting',
      reason: { code, on },
    });
  });

  it.each([ERROR_CODES.PIPELINE_UNFIXED, ERROR_CODES.SPEND_LIMIT])(
    'keeps %s as the wait of a run at implement that a review, checks or pipeline sent back',
    (code) => {
      const returned = { currentStep: 'implement', ownerInstance: null, activeAttempt: null, attemptsPipeline: 1 };
      const columns = stateColumns(returned, { status: 'waiting', reason: { code, message: 'm' } });

      expect(storedState({ ...returned, ...columns })).toMatchObject({
        state: 'waiting',
        reason: { code, message: 'm', on: 'person' },
      });
    },
  );

  it('keeps a stored RESOURCE_UNKNOWN as failed, and reads a stored DOCKER_UNAVAILABLE as a wait on something outside', () => {
    expect(storedState({ ...writtenColumns('failed', ERROR_CODES.RESOURCE_UNKNOWN) })).toMatchObject({
      state: 'failed',
      reason: { code: ERROR_CODES.RESOURCE_UNKNOWN },
    });
    expect(storedState({ ...writtenColumns('waiting', ERROR_CODES.DOCKER_UNAVAILABLE) })).toMatchObject({
      state: 'waiting',
      reason: { code: ERROR_CODES.DOCKER_UNAVAILABLE, on: 'outside' },
    });
  });
});

describe('the wait record', () => {
  const retryAt = '2026-11-12T14:05:00.000Z';
  const wait = { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'host is down', retryAt };
  const row = () => ({ ...writtenColumns('running'), stateReason: null as string | null }) as RunEntity;
  const record = (run: RunEntity) => JSON.parse(run.stateReason ?? 'null') as Record<string, unknown>;

  it('stores what the wait waits on, its next try and since when a run starts waiting', () => {
    const run = row();
    writeRunState(run, { status: 'waiting', reason: wait, at: '2026-11-12T14:00:00.000Z' });
    expect(record(run)).toMatchObject({ ...wait, on: 'outside', since: '2026-11-12T14:00:00.000Z' });
  });

  it('keeps since while the code stays and sets it again when the code changes', () => {
    const run = row();
    writeRunState(run, { status: 'waiting', reason: wait, at: '2026-11-12T14:00:00.000Z' });
    writeRunState(run, { status: 'waiting', reason: { ...wait, retryAt: 'later' }, at: '2026-11-12T15:00:00.000Z' });
    expect(record(run)).toMatchObject({ retryAt: 'later', since: '2026-11-12T14:00:00.000Z' });
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.DOCKER_UNAVAILABLE, message: 'docker is down' },
      at: '2026-11-12T16:00:00.000Z',
    });
    expect(record(run)).toMatchObject({ code: ERROR_CODES.DOCKER_UNAVAILABLE, since: '2026-11-12T16:00:00.000Z' });
  });
});

describe('the epic mark', () => {
  it('markEpic sets the time the plan split and clearEpic clears it', () => {
    const run = { epicAt: null as string | null };
    markEpic(run, '2026-11-13T10:00:00.000Z');
    expect(run.epicAt).toBe('2026-11-13T10:00:00.000Z');
    clearEpic(run);
    expect(run.epicAt).toBeNull();
  });
});

describe('deriveState of a skipped task', () => {
  it.each(['failed', 'waiting', 'running'])('is skipped whatever the status (%s)', (status) => {
    const stateReason = JSON.stringify({ code: REASON.skipped, message: 'this task was skipped' });
    expect(storedState({ status, stateReason })).toMatchObject({ state: 'done', outcome: 'skipped' });
  });
});

const reasonOf = (code: string, message = 'm') => JSON.stringify({ code, message });
const read = (columns: { state: string | null; stateReason: string | null }) => ({
  state: columns.state,
  code: columns.stateReason ? (JSON.parse(columns.stateReason) as { code: string }).code : null,
});

describe('storedState', () => {
  it('reads a stored NEEDS_ANSWERS as waiting', () => {
    const run = { status: 'waiting', state: 'waiting', stateReason: reasonOf('NEEDS_ANSWERS', 'waiting for a person') };
    expect(storedState(run)).toEqual({
      state: 'waiting',
      reason: { code: 'NEEDS_ANSWERS', message: 'waiting for a person', on: 'person' },
      outcome: null,
    });
  });

  it('reads a null state as waiting on a person with no reason', () => {
    const idle = { state: 'waiting', reason: null, outcome: null };
    expect(storedState({ status: 'waiting', state: null, stateReason: null })).toEqual(idle);
  });

  it('gives the outcome of a done run from its merge outcome or from the skip reason, and none to any other run', () => {
    const closed = JSON.stringify({ closed: { repo: 'r', by: null, at: 'a' } });
    expect(storedState({ status: 'done', state: 'done', mergeOutcome: closed }).outcome).toBe('closed');
    expect(storedState({ status: 'done', state: 'done', stateReason: reasonOf(REASON.skipped) }).outcome).toBe(
      'skipped',
    );
    expect(storedState({ status: 'failed', state: 'failed', mergeOutcome: closed }).outcome).toBeNull();
  });
});

describe('liveState', () => {
  const waiting = { status: 'waiting', state: 'waiting', stateReason: null };
  const running = { status: 'running', state: 'working', stateReason: null };

  it('equals the stored state without live facts', () => {
    expect(liveState(waiting, {})).toEqual(storedState(waiting));
    expect(liveState(running, {})).toEqual(storedState(running));
  });

  it('shows a run with a command in flight as waiting on a place, queued', () => {
    expect(liveState(waiting, { queued: true })).toMatchObject({ state: 'waiting', reason: { code: REASON.queued } });
  });

  it('shows a working run with a stop in flight as working, with the reason that the stop is in flight', () => {
    expect(liveState(running, { stopping: true })).toMatchObject({
      state: 'working',
      reason: { code: REASON.stopping },
    });
  });

  it('shows the words of an agent that waits for a place', () => {
    const wait = { code: REASON.agentPlace, message: 'one place free soon' };
    const stored = { ...running, ...startWaitColumns(wait) };
    expect(liveState(stored, {}).reason?.message).toBe('one place free soon');
  });
});

describe('writeOpenItemState from the facts of a row', () => {
  const facts = { needsAnswers: false };

  it('says waiting for a person on a run with open questions', () => {
    expect(read(columnsOf({ status: 'waiting' }, { ...facts, needsAnswers: true }))).toEqual({
      state: 'waiting',
      code: 'NEEDS_ANSWERS',
    });
  });

  it('says waiting for the backlog planner on a run whose open questions the planner holds', () => {
    expect(read(columnsOf({ status: 'waiting' }, { ...facts, asksPlanner: true }))).toEqual({
      state: 'waiting',
      code: 'ASKS_PLANNER',
    });
  });

  it('says waiting for the epic planner on a part whose open questions its epic planner holds', () => {
    const part = { needsAnswers: false, asksPlanner: true, epicPlanner: true };
    const { stateReason } = columnsOf({ status: 'waiting' }, part);
    expect(JSON.parse(stateReason ?? '{}')).toMatchObject({
      code: 'ASKS_PLANNER',
      message: "waiting for the epic's planner",
    });
  });

  it('says waiting for the backlog planner when the facts carry no part flag', () => {
    const { stateReason } = columnsOf({ status: 'waiting' }, { ...facts, asksPlanner: true });
    expect(JSON.parse(stateReason ?? '{}')).toMatchObject({
      code: 'ASKS_PLANNER',
      message: 'waiting for the backlog planner',
    });
  });

  it('says waiting for a person when one question is the planner’s and another is passed on', () => {
    expect(read(columnsOf({ status: 'waiting' }, { ...facts, asksPlanner: true, needsAnswers: true }))).toEqual({
      state: 'waiting',
      code: 'NEEDS_ANSWERS',
    });
  });

  it('clears the open questions once they are gone', () => {
    const run = { status: 'waiting', stateReason: reasonOf('NEEDS_ANSWERS') };
    expect(read(columnsOf(run, facts))).toEqual({ state: 'waiting', code: null });
  });

  it('marks a run that went back to implement as returned', () => {
    expect(read(columnsOf({ status: 'waiting', currentStep: 'implement', attemptsPipeline: 1 }, facts))).toEqual({
      state: 'waiting',
      code: REASON.returned,
    });
  });

  it('keeps a stored waiting code such as RUNTIME_LIMIT', () => {
    const run = { status: 'waiting', state: 'waiting', stateReason: reasonOf(ERROR_CODES.RUNTIME_LIMIT) };
    expect(read(columnsOf(run, { ...facts, needsAnswers: true }))).toEqual({
      state: 'waiting',
      code: ERROR_CODES.RUNTIME_LIMIT,
    });
  });

  it('keeps the code a waiting row stores', () => {
    expect(read(writtenColumns('waiting', ERROR_CODES.GIT_RULES))).toEqual({
      state: 'waiting',
      code: ERROR_CODES.GIT_RULES,
    });
  });

  it('keeps a stored code that is not on the kept list over the loop limit a step gives alone', () => {
    expect(read(writtenColumns('waiting', ERROR_CODES.DISK_LOW))).toEqual({
      state: 'waiting',
      code: ERROR_CODES.DISK_LOW,
    });
  });

  it('keeps a stored code on the kept list over the code of the error text', () => {
    expect(read(writtenColumns('waiting', ERROR_CODES.SPEND_LIMIT))).toEqual({
      state: 'waiting',
      code: ERROR_CODES.SPEND_LIMIT,
    });
  });

  it('keeps a stored stopped reason', () => {
    expect(read(writtenColumns('stopped', REASON.stopped))).toEqual({
      state: 'stopped',
      code: REASON.stopped,
    });
  });

  describe('code precedence', () => {
    const stored = (code: string) => {
      const status = code === REASON.stopped ? 'stopped' : waitOrFail(code).status;
      const { state, reason } = storedState(writtenColumns(status, code));
      return { state, code: reason?.code };
    };

    it.each([
      [REASON.stopped, 'stopped'],
      [ERROR_CODES.RESOURCE_UNKNOWN, 'failed'],
      [ERROR_CODES.INPUT_MISSING, 'failed'],
      [ERROR_CODES.SUBTASK_BLOCKED, 'waiting'],
      [ERROR_CODES.PARENT_TREE_CONFLICT, 'waiting'],
      [REASON.loopLimit, 'waiting'],
      [ERROR_CODES.PIPELINE_UNFIXED, 'waiting'],
    ])('keeps a stored %s over the code of the error text', (code, state) => {
      expect(stored(code)).toEqual({ state, code });
    });
  });
});

describe('writeOpenItemState', () => {
  const row = (status: string, state: string | null = null, stateReason: string | null = null) => ({
    status,
    state,
    stateReason,
  });
  const none = { needsAnswers: false, asksPlanner: false };

  it.each([
    [{ ...none, needsAnswers: true }, 'NEEDS_ANSWERS', 'person'],
    [{ ...none, asksPlanner: true }, REASON.asksPlanner, 'planner'],
    [none, null, undefined],
  ])('sets the state of a waiting run from the facts %j', (facts, code, on) => {
    const run = row('waiting');
    writeOpenItemState(run, facts);
    expect(storedState(run)).toEqual({
      state: 'waiting',
      reason: code ? { code, message: expect.any(String) as string, on } : null,
      outcome: null,
    });
  });

  it('marks a waiting run at implement with an earlier return as returned', () => {
    const run = { ...row('waiting'), currentStep: 'implement', attemptsChecks: 1 };
    writeOpenItemState(run, none);
    expect(storedState(run).reason?.code).toBe(REASON.returned);
  });

  it.each(['running', 'done', 'failed', 'stopped'])(
    'leaves a %s row with a stored state as its writer wrote it',
    (status) => {
      const reason = JSON.stringify({ code: 'KEPT', message: 'kept' });
      const run = row(status, 'working', reason);
      writeOpenItemState(run, { ...none, needsAnswers: true });
      expect(run).toEqual(row(status, 'working', reason));
    },
  );

  it('leaves a waiting row with a reason of its own as its writer wrote it', () => {
    const reason = JSON.stringify({ code: ERROR_CODES.PIPELINE_UNFIXED, message: 'failed twice' });
    const run = row('waiting', 'waiting', reason);
    writeOpenItemState(run, none);
    expect(run).toEqual(row('waiting', 'waiting', reason));
  });

  it('fills a running row that has no state', () => {
    const run = row('running');
    writeOpenItemState(run, none);
    expect(run.state).toBe('working');
  });

  it('keeps WRITTEN_WHOLE to the statuses whose writers store the whole state', () => {
    expect(WRITTEN_WHOLE).toEqual(['running', 'done', 'failed', 'stopped']);
  });
});
