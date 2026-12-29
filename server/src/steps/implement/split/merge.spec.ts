import { StepStopped } from '../../../agent/run/step-stopped';
import { haltSignal, runInHaltScope } from '../../../core/runtime/halt-scope';
import type { Subtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import type { MergeLanding } from '../../shared/publishing/merge-landing';
import type { RepositoryHost } from '../../shared/git-work/repository-host';
import type { RunNames } from '../../shared/reports/run-names';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { SplitRebase } from './rebase';
import { SplitMerge } from './merge';

describe('SplitMerge', () => {
  it('deletes the branch of a merged task outside the halt of the step that merged it', async () => {
    const deleted: (AbortSignal | undefined)[] = [];
    const subtasks = {
      find: () => Promise.resolve({ id: 'child' }),
      mergeRequests: () => Promise.resolve([{ project: 'acme/demo', repo: 'demo' }]),
      branchOf: () => Promise.resolve('feature/task-a'),
      recordMerged: () => Promise.resolve(),
      fastForward: () => Promise.resolve(null),
    };
    const landing = { land: () => Promise.resolve({ kind: 'merged', merged: { 'acme/demo': 'sha-1' } }) };
    const host = {
      deleteBranch: () => {
        deleted.push(haltSignal());
        return Promise.resolve();
      },
    };
    const rebases = { afterMerge: (_parent: RunEntity, tasks: Subtask[]) => Promise.resolve(tasks) };
    const names = { learnedRules: () => Promise.resolve([]) };
    const merge = new SplitMerge(
      subtasks as unknown as SubtaskOps,
      landing as unknown as MergeLanding,
      host as unknown as RepositoryHost,
      rebases as unknown as SplitRebase,
      names as unknown as RunNames,
    );
    const halt = new AbortController();
    halt.abort(new StepStopped());
    const task = { id: 'a', status: 'green', title: 'Task A' } as unknown as Subtask;

    await runInHaltScope(halt.signal, () => merge.run({ key: 'PROJ-1' } as RunEntity, [task]));

    expect(deleted).toEqual([undefined]);
  });
});
