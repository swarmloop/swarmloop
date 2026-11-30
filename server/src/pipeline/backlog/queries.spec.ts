import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { backlogHarness } from './main/backlog.spec-helpers';
import { backlogQueriesOn } from './queries.spec-helpers';

type Harness = Awaited<ReturnType<typeof backlogHarness>>;

async function withHarness(body: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await backlogHarness();
  try {
    await body(harness);
  } finally {
    await harness.scheduler().onModuleDestroy();
    await harness.db.close();
  }
}

async function spend(harness: Harness, runKey: string, usd: number, chatId: string): Promise<void> {
  const calls = harness.db.app.get(AgentCallRepository);
  const id = await calls.open({
    kind: 'call',
    startedAt: harness.db.clock.iso(),
    resumed: false,
    runtime: 'claude',
    model: 'claude-opus-5-5',
    requestText: 'do it',
    runKey,
    step: 'implement',
    chatId,
  });
  await calls.addRequest(id, {
    model: 'claude-opus-5-5',
    input: 1,
    cacheRead: 0,
    cacheWrite: 0,
    output: 1,
    usd,
    price: { input: 5, output: 25 },
  });
}

describe('BacklogQueries view', () => {
  it("shows a task's figures and a milestone's cost with its two parts, and no turn in a task's cost", () =>
    withHarness(async (h) => {
      const backlog = await h.seedBacklog('shop');
      const id = backlog.id as number;
      const milestone = await h.seedMilestone(id, 1);
      await h.seedTask(id, 'pay', { milestoneId: milestone.id as number, runKey: 'pay-1', status: 'running' });
      await h.markSplit('pay-1');
      const parent = (await h.runs.findRun('pay-1'))!;
      await h.runs.openSubtask('pay-1-a', parent.id, 'a');
      await spend(h, 'pay-1', 1, 'chat-1');
      await spend(h, 'pay-1-a', 2, 'chat-2');
      const chat = h.db.app.get(BacklogChatRepository);
      const turn = { backlogId: id, status: 'done' as const, reason: '', nextTryAt: null, createdAt: h.db.clock.iso() };
      await chat.saveTurn({ ...turn, turnKey: 'in-m1', milestoneId: milestone.id, usd: 0.5 });
      await chat.saveTurn({ ...turn, turnKey: 'in-none', milestoneId: null, usd: 4 });

      const view = await backlogQueriesOn(h.db.app, h.db.clock).view('shop');

      expect(view.tasks[0]).toMatchObject({ usd: 3, subtasks: [{ runKey: 'pay-1-a', usd: 2 }] });
      expect(view.milestones[0].cost).toEqual({ usd: 3.5, tasksUsd: 3, plannerUsd: 0.5 });
      expect(view.milestones[0].etaMs).toBeGreaterThan(0);
    }));
});
