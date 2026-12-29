import type { RunEntity } from '../../../history/entities';
import type { PlanChatLog, PlanRevision } from '../../../contract/backlog/plan-chat';
import type { Subtask } from '../../../contract/steps/subtask';
import { closeDropped, type DroppedDeps } from './dropped';

const PARENT = { id: 1, key: 'PROJ-1' } as unknown as RunEntity;
const AT = '2026-01-01T00:00:00.000Z';

const task = (id: string): Subtask => ({
  id,
  title: id,
  description: '',
  depends: [],
  files: [],
  proof: '',
  status: 'waiting',
});

function part(taskId: string, status = 'waiting'): RunEntity {
  return { id: taskId.length + 1, key: `PROJ-1-${taskId}`, taskId, status } as unknown as RunEntity;
}

function revision(reason: string, dropped: string[]): PlanRevision {
  return { version: 1, reason, summary: '', added: [], changed: [], dropped, at: AT };
}

/** The closes the sweep made in order, the parts whose close does not take yet, and the plan chats of the parts. */
function world(revisions: Record<string, PlanRevision[]> = {}) {
  const closes: string[] = [];
  const refused = new Set<string>();
  const deps: DroppedDeps = {
    subtasks: {
      closeSkipped: async (_parent, run, reason) => {
        closes.push(`${run.key}: ${reason}`);
        if (!refused.has(run.key)) run.status = 'done';
      },
    },
    chat: {
      read: async (key: string): Promise<PlanChatLog> => ({
        entries: [],
        revisions: revisions[key] ?? [],
      }),
    },
  };
  return { deps, closes, refused };
}

describe('closeDropped', () => {
  it("closes a waiting part the list dropped, with the planner's reason", async () => {
    const { deps, closes } = world({ 'PROJ-1-c': [revision('not needed', ['c line'])] });

    await closeDropped(deps, PARENT, [task('b')], [part('b'), part('c')]);

    expect(closes).toEqual(['PROJ-1-c: skipped by its epic: not needed']);
  });

  it('leaves a part the list holds and a done part alone', async () => {
    const { deps, closes } = world();

    await closeDropped(deps, PARENT, [task('b')], [part('b'), part('d', 'done')]);

    expect(closes).toEqual([]);
  });

  it('words the close with the default note when the dropped part has no revision', async () => {
    const { deps, closes } = world();

    await closeDropped(deps, PARENT, [], [part('c')]);

    expect(closes).toEqual(['PROJ-1-c: skipped by its epic: nothing left to do']);
  });

  it('takes the reason of the latest revision that dropped a task', async () => {
    const { deps, closes } = world({
      'PROJ-1-c': [revision('first', ['c line']), revision('later', []), revision('second', ['c line'])],
    });

    await closeDropped(deps, PARENT, [], [part('c')]);

    expect(closes).toEqual(['PROJ-1-c: skipped by its epic: second']);
  });

  it('closes a part whose close did not take again on the next call', async () => {
    const parts = [part('c')];
    const { deps, closes, refused } = world();
    refused.add('PROJ-1-c');

    await closeDropped(deps, PARENT, [], parts);
    expect(parts[0].status).toBe('waiting');

    refused.clear();
    await closeDropped(deps, PARENT, [], parts);

    expect(closes).toHaveLength(2);
    expect(parts[0].status).toBe('done');
  });
});
