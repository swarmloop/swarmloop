import type { RunEntity } from '../../../history/entities';
import type { Subtask } from '../../../contract/steps/subtask';
import type { StepContext } from '../../step-core';
import { SplitRoute } from './route';

const task = (id: string, status: Subtask['status']): Subtask => ({
  id,
  title: id,
  description: id,
  depends: [],
  files: [],
  proof: id,
  status,
});

function routeOf() {
  const route = new SplitRoute({
    subtasks: { find: async () => null },
    clock: { now: () => 0, iso: () => '2026-01-01T00:00:00.000Z' },
    flows: {},
    visits: {},
  } as never);
  const ctx = { opened: { run: { key: 'epic' } as RunEntity, startedAt: 'at' } } as unknown as StepContext;
  const route$ = (tasks: Subtask[], open: string[]) =>
    route.route(ctx, tasks, open, [], { refusal: null, unfetched: null });
  return route$;
}

describe('the route after an epic pass', () => {
  const tasks = [task('a', 'running'), task('b', 'green'), task('c', 'waiting')];

  it('waits on its parts, not on questions, when it has no question of its own', async () => {
    const { route: next } = await routeOf()(tasks, []);

    expect(next).toMatchObject({ to: 'wait', code: 'SUBTASKS_RUNNING' });
  });

  it("waits with 'questions are open' while the epic has a question of its own", async () => {
    const { route: next } = await routeOf()(tasks, ['Which one?']);

    expect(next).toEqual({ to: 'wait', reason: 'questions are open' });
  });
});
