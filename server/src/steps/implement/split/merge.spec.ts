import { StepStopped } from '../../../agent/run/step-stopped';
import { haltSignal, runInHaltScope } from '../../../core/runtime/halt-scope';
import type { Subtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import type { MergeLanding } from '../../shared/publishing/merge-landing';
import type { RepositoryAccess } from '../../shared/git-work/repository-access';
import type { RepositoryHost } from '../../shared/git-work/repository-host';
import type { RunNames } from '../../shared/reports/run-names';
import type { SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { SplitRebase } from './rebase';
import { SplitMerge } from './merge';

describe('SplitMerge', () => {
  const noneReadOnly = { readOnly: () => Promise.resolve<string[]>([]) };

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
      noneReadOnly as unknown as RepositoryAccess,
    );
    const halt = new AbortController();
    halt.abort(new StepStopped());
    const task = { id: 'a', status: 'green', title: 'Task A' } as unknown as Subtask;

    await runInHaltScope(halt.signal, () => merge.run({ key: 'PROJ-1' } as RunEntity, [task]));

    expect(deleted).toEqual([undefined]);
  });

  it('does not land a request in a repository marked read only after its part published it', async () => {
    const landed: { requests: { repo: string }[] }[] = [];
    const subtasks = {
      find: () => Promise.resolve({ id: 'child' }),
      mergeRequests: () =>
        Promise.resolve([
          { project: 'acme/demo', repo: 'demo', iid: 1 },
          { project: 'acme/legacy', repo: 'legacy', iid: 2 },
        ]),
      branchOf: () => Promise.resolve('feature/task-a'),
      recordMerged: () => Promise.resolve(),
      fastForward: () => Promise.resolve(null),
    };
    const landing = {
      land: (input: { requests: { repo: string }[] }) => {
        landed.push(input);
        return Promise.resolve({ kind: 'merged', merged: { 'acme/demo': 'sha-1' } });
      },
    };
    const access = { readOnly: () => Promise.resolve(['legacy']) };
    const merge = new SplitMerge(
      subtasks as unknown as SubtaskOps,
      landing as unknown as MergeLanding,
      { deleteBranch: () => Promise.resolve() } as unknown as RepositoryHost,
      { afterMerge: (_parent: RunEntity, tasks: Subtask[]) => Promise.resolve(tasks) } as unknown as SplitRebase,
      { learnedRules: () => Promise.resolve([]) } as unknown as RunNames,
      access as unknown as RepositoryAccess,
    );
    const task = { id: 'a', status: 'green', title: 'Task A' } as unknown as Subtask;

    await merge.run({ key: 'PROJ-1' } as RunEntity, [task]);

    expect(landed.map((input) => input.requests.map((request) => request.repo))).toEqual([['demo']]);
  });

  it('merges a part whose every request is in a read-only repository with what it merged, lands nothing, and moves on', async () => {
    const landed: string[] = [];
    const recorded: { child: string; projects: string[]; readOnly: readonly string[] }[] = [];
    const closed: string[] = [];
    const deleted: string[] = [];
    const subtasks = {
      find: (_parent: RunEntity, taskId: string) => Promise.resolve({ id: `child-${taskId}` }),
      mergeRequests: (child: { id: string }) =>
        Promise.resolve(
          child.id === 'child-a'
            ? [{ project: 'acme/legacy', repo: 'legacy', iid: 2 }]
            : [{ project: 'acme/demo', repo: 'demo', iid: 1 }],
        ),
      branchOf: (child: { id: string }) => Promise.resolve(`feature/${child.id}`),
      recordMerged: (
        _parent: RunEntity,
        child: { id: string },
        merge: { requests: { project: string }[]; readOnly: readonly string[] },
      ) => {
        recorded.push({
          child: child.id,
          projects: merge.requests.map((request) => request.project),
          readOnly: merge.readOnly,
        });
        return Promise.resolve();
      },
      closeSkipped: (_parent: RunEntity, child: { id: string }) => {
        closed.push(child.id);
        return Promise.resolve();
      },
      fastForward: () => Promise.resolve(null),
    };
    const landing = {
      land: (input: { title: string }) => {
        landed.push(input.title);
        return Promise.resolve({ kind: 'merged', merged: { 'acme/demo': 'sha-2' } });
      },
    };
    const host = {
      deleteBranch: (_parent: RunEntity, _project: string, branch: string) => {
        deleted.push(branch);
        return Promise.resolve();
      },
    };
    const merge = new SplitMerge(
      subtasks as unknown as SubtaskOps,
      landing as unknown as MergeLanding,
      host as unknown as RepositoryHost,
      { afterMerge: (_parent: RunEntity, tasks: Subtask[]) => Promise.resolve(tasks) } as unknown as SplitRebase,
      { learnedRules: () => Promise.resolve([]) } as unknown as RunNames,
      { readOnly: () => Promise.resolve(['legacy']) } as unknown as RepositoryAccess,
    );
    const tasks = [
      { id: 'a', status: 'green', title: 'Task A' },
      { id: 'b', status: 'green', title: 'Task B' },
    ] as unknown as Subtask[];

    const outcome = await merge.run({ key: 'PROJ-1' } as RunEntity, tasks);

    expect(landed).toEqual(['Task B']);
    expect(recorded).toEqual([
      { child: 'child-a', projects: ['acme/legacy'], readOnly: ['legacy'] },
      { child: 'child-b', projects: ['acme/demo'], readOnly: ['legacy'] },
    ]);
    // The read-only part is neither closed nor has its branch deleted: only the landed part's branch goes.
    expect(closed).toEqual([]);
    expect(deleted).toEqual(['feature/child-b']);
    const partA = outcome.tasks.find((task) => task.id === 'a');
    expect(partA).toMatchObject({ status: 'merged', merged: {} });
    expect(partA?.note).toContain('stays open');
    expect(outcome.refusal).toBeNull();
  });
});
