import type { RunEntity } from '../../../history/entities';
import { writeRunState, type RunStateChange } from '../../../history/run-state';
import type { Subtask } from '../../../contract/steps/subtask';
import { mergeWaits } from './merge-wait';

const plan: Subtask[] = [
  { id: 'a', title: 'a', description: '', depends: [], files: [], proof: 'p', status: 'green', note: 'CI runs' },
];

function child(change: RunStateChange): RunEntity {
  const run = { key: 'K-1-a', taskId: 'a', parentRunId: 1, status: 'waiting', stateReason: null } as RunEntity;
  writeRunState(run, change);
  return run;
}

describe('mergeWaits', () => {
  const waits = (run: RunEntity) => mergeWaits(new Map([['K-1', plan]]), [run], new Map([[1, 'K-1']]));

  it('gives a done part with no merge outcome the note of its task', () => {
    expect(waits(child({ status: 'done', currentStep: 'done' })).get('K-1-a')).toEqual({ mergeWait: 'CI runs' });
  });

  it('gives a skipped part no wait', () => {
    const skipped = child({ status: 'done', currentStep: 'done', reason: { code: 'SKIPPED', message: 'skipped' } });

    expect(waits(skipped).size).toBe(0);
  });
});
