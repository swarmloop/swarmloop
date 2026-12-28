import type { RunSummary } from '../../../contract/api';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { REASON } from '../../../contract/states/run-state';
import { byNewest, isRunningTopLevel } from './running-now';

function row(key: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    key,
    name: key,
    title: `Title ${key}`,
    status: 'working',
    currentStep: 'implement',
    createdAt: '2026-11-30T08:00:00.000Z',
    updatedAt: '2026-11-30T08:00:00.000Z',
    stepStartedAt: null,
    durationMs: 0,
    usd: 1,
    state: 'working',
    stateReason: null,
    outcome: null,
    ...extra,
  };
}

const epicWaiting = {
  state: 'waiting' as const,
  stateReason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: '1 running' },
};

describe('isRunningTopLevel', () => {
  it('keeps working runs and runs that wait for subtasks, and leaves out subtasks, stopped and planned runs', () => {
    const rows = [
      row('a'),
      row('b', epicWaiting),
      row('c', { state: 'waiting', stateReason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'w' } }),
      row('sub', { parentKey: 'b', taskId: 't1' }),
      row('stopped', { state: 'stopped' }),
      row('planned', { state: 'waiting', stateReason: { code: REASON.notStarted, message: 'later' } }),
    ];
    expect(rows.filter(isRunningTopLevel).map((run) => run.key)).toEqual(['a', 'b', 'c']);
  });
});

describe('byNewest', () => {
  it('orders the newest first, ties by key', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((key, index) =>
      row(key, { createdAt: `2026-11-30T0${index < 3 ? index : 3}:00:00.000Z` }),
    );
    expect(rows.sort(byNewest).map((run) => run.key)).toEqual(['d', 'e', 'c', 'b', 'a']);
  });
});
