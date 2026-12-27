import type { Subtask } from '../../../contract/steps/subtask';
import type { RunEntity } from '../../../history/entities';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import type { RepositoryDocs } from '../../shared/subtasks/repository-docs';
import type { RebaseEvent, SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { SplitRebase } from './rebase';

const parent = { key: 'f1', startedBy: 'ada', codeHost: 'gitlab' } as RunEntity;
const task = (id: string, files: string[] = []) => ({ id, status: 'waiting', files, note: '' }) as unknown as Subtask;

/** Fakes of the part runs: which keep their wait, which conflict, and the moves they were sent. */
function setup(options: { keeps: string[]; conflicting: string[]; docs?: Record<string, string[]>; named?: string[] }) {
  const moved: { key: string; event?: RebaseEvent }[] = [];
  const subtasks = {
    find: (_parent: RunEntity, id: string) => Promise.resolve({ key: id } as RunEntity),
    keepsWait: (run: RunEntity) => Promise.resolve(options.keeps.includes(run.key)),
    mergeRequests: (run: RunEntity) =>
      Promise.resolve(options.conflicting.includes(run.key) ? [{ repo: 'web', project: 'acme/web', iid: 1 }] : []),
    conflictFiles: () => Promise.resolve(options.named ?? []),
    rebase: (run: RunEntity, event?: RebaseEvent) => {
      moved.push({ key: run.key, event });
      return Promise.resolve(!options.keeps.includes(run.key));
    },
  } as unknown as SubtaskOps;
  const hosts = {
    hostFor: () => Promise.resolve({ readMergeRequest: () => Promise.resolve({ conflicts: true }) }),
  } as unknown as CodeHostRegistry;
  const docs = {
    ofRun: () => Promise.resolve(new Map(Object.entries(options.docs ?? {}))),
  } as unknown as RepositoryDocs;
  return { moved, rebase: new SplitRebase(subtasks, hosts, docs) };
}

describe('SplitRebase.afterMerge', () => {
  it('moves a task that waits on a person or a sibling, notes why, and leaves it as it was', async () => {
    const { moved, rebase } = setup({ keeps: ['b'], conflicting: [] });
    const tasks = [task('a'), task('b')];
    const next = await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved).toEqual([{ key: 'b', event: { tip: 'web@tip', note: 'rebased onto the epic after a merged' } }]);
    expect(next[1]).toBe(tasks[1]);
  });

  it('moves no task that waits on nothing and does not conflict', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: [] });
    const tasks = [task('a'), task('b')];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved).toEqual([]);
  });

  it('names the file under a folder entry in the note of a conflicting task when the host finds none', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'] });
    const tasks = [task('a', ['server/src/api/x.ts']), task('b', ['server/src/api/'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved).toEqual([
      {
        key: 'b',
        event: { tip: 'web@tip', note: 'rebased onto the epic after a merged (conflict in server/src/api/x.ts)' },
      },
    ]);
  });

  it('moves a task that conflicts and marks it running', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'] });
    const tasks = [task('a'), task('b')];
    const next = await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved.map((sent) => sent.key)).toEqual(['b']);
    expect(next[1].status).toBe('running');
  });

  it('has no conflict list in the note when the tasks share only a doc file and git names none', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'], docs: { web: ['docs/'] } });
    const tasks = [task('a', ['docs/x.md']), task('b', ['docs/x.md'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved[0].event?.note).toBe('rebased onto the epic after a merged');
  });

  it('names only the code file when the tasks share a doc file and a code file', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'], docs: { web: ['docs/'] } });
    const tasks = [task('a', ['docs/x.md', 'x.ts']), task('b', ['docs/x.md', 'x.ts'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved[0].event?.note).toBe('rebased onto the epic after a merged (conflict in x.ts)');
  });

  it('lists a shared file only of the same repository', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'], docs: { web: [], api: [] } });
    const tasks = [task('a', ['web/x.ts']), task('b', ['api/x.ts'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved[0].event?.note).toBe('rebased onto the epic after a merged');
  });

  it('lists a shared file of the same repository by its name in that repository', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'], docs: { web: [], api: [] } });
    const tasks = [task('a', ['web/x.ts']), task('b', ['web/x.ts'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved[0].event?.note).toBe('rebased onto the epic after a merged (conflict in web/x.ts)');
  });

  it('names the doc file that git names, as for any conflict', async () => {
    const { moved, rebase } = setup({ keeps: [], conflicting: ['b'], docs: { web: ['docs/'] }, named: ['docs/x.md'] });
    const tasks = [task('a', ['docs/x.md']), task('b', ['docs/x.md'])];
    await rebase.afterMerge(parent, tasks, tasks[0], 'web@tip');
    expect(moved[0].event?.note).toBe('rebased onto the epic after a merged (conflict in docs/x.md)');
  });
});
