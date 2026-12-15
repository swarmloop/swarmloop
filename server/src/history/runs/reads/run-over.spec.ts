import type { RunEntity } from '../../entities';
import { runOver } from './run-over';

type Shape = 'plain' | 'epic' | 'part';

/** A row as its writer stores it: the state and the reason code, the merge outcome for a done run. */
function run(state: string, shape: Shape = 'plain', code?: string, outcome?: object): RunEntity {
  const on = code === 'READY_TO_MERGE' ? 'merge' : 'person';
  return {
    status: state === 'done' ? 'done' : 'waiting',
    state,
    stateReason: code ? JSON.stringify({ code, message: 'm', on }) : null,
    mergeOutcome: outcome ? JSON.stringify(outcome) : null,
    parentRunId: shape === 'part' ? 1 : null,
    epicAt: shape === 'epic' ? '2026-11-27T00:00:00.000Z' : null,
  } as RunEntity;
}

const merged = { merged: {} };
const closed = { closed: { repo: 'r', by: null, at: 'a' } };

describe('runOver', () => {
  it('is true for a run a person stopped', () => {
    expect(runOver(run('stopped', 'plain', 'STOPPED'))).toBe(true);
  });

  it.each([
    ['merged', 'done', undefined, merged],
    ['closed', 'done', undefined, closed],
    ['skipped', 'done', 'SKIPPED', undefined],
    ['ready to merge', 'waiting', 'READY_TO_MERGE', undefined],
    ['failed', 'failed', undefined, undefined],
  ] as const)('is true for a plain run or a part that is %s', (_name, state, code, outcome) => {
    expect(runOver(run(state, 'plain', code, outcome))).toBe(true);
    expect(runOver(run(state, 'part', code, outcome))).toBe(true);
  });

  it.each([
    ['working', 'working', undefined],
    ['idle', 'waiting', undefined],
    ['waiting on a person', 'waiting', 'SPEND_LIMIT'],
  ] as const)('is false for a plain run that is %s', (_name, state, code) => {
    expect(runOver(run(state, 'plain', code))).toBe(false);
  });

  it('is true for an epic parent that merged, closed or was skipped', () => {
    expect(runOver(run('done', 'epic', undefined, merged))).toBe(true);
    expect(runOver(run('done', 'epic', undefined, closed))).toBe(true);
    expect(runOver(run('done', 'epic', 'SKIPPED'))).toBe(true);
  });

  it('is false for an epic parent that is ready to merge or failed, which still gets answers and a merge look', () => {
    expect(runOver(run('waiting', 'epic', 'READY_TO_MERGE'))).toBe(false);
    expect(runOver(run('failed', 'epic'))).toBe(false);
  });
});
