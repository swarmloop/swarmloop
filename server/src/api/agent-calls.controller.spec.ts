import { DataSource } from 'typeorm';
import { AgentCallQueries } from '../history/agent-calls/agent-call-queries';
import { at, seedCall, seedPing } from '../history/agent-calls/agent-call-queries.spec-helpers';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { repositoryDatabase } from '../history/repository.spec-helpers';
import { checkInput } from '../core/input/check-input';
import { AgentCallsController, keepWarmQuery, timelineQuery, totalsQuery } from './agent-calls.controller';

async function withController(
  test: (controller: AgentCallsController, log: AgentCallRepository, data: DataSource) => Promise<void>,
) {
  const db = await repositoryDatabase();
  try {
    const data = db.app.get(DataSource);
    const controller = new AgentCallsController(new AgentCallQueries(data));
    await test(controller, db.app.get(AgentCallRepository), data);
  } finally {
    await db.close();
  }
}

describe('AgentCallsController', () => {
  it('answers the totals, the timeline and the keep-warm figures of the log', async () => {
    await withController(async (controller, log, data) => {
      const first = await seedCall(log, {
        usd: 2,
        start: { taskSlug: 'a', step: 'implement', chatId: 'c1', startedAt: at(10) },
        end: { finishedAt: at(10, 5) },
      });
      await seedPing(data, log, { chatId: 'c1', previousId: first, startedAt: at(10, 55), usd: 0.01, taskSlug: 'a' });

      const totals = await controller.totals({ by: 'step' });
      expect(totals.by).toBe('step');
      expect(totals.lines).toEqual([expect.objectContaining({ key: 'implement', usd: 2 })]);
      const timeline = await controller.timeline({ task: 'a' });
      expect(timeline.entries.map((entry) => entry.kind)).toEqual(['new-chat', 'ping']);
      const implement = await controller.totals({ by: 'step', step: 'implement' });
      expect(implement.lines).toEqual([expect.objectContaining({ key: 'implement', usd: 2 })]);
      const warm = await controller.keepWarm({ ttl: 50, task: 'a' });
      expect(warm).toEqual(expect.objectContaining({ ttlMinutes: 50, pings: 1 }));
    });
  });
});

describe('the queries of the agent calls', () => {
  it('convert the strings of a query and fill the default lifetime', () => {
    expect(checkInput(totalsQuery, { by: 'step', step: '' })).toEqual({ by: 'step', step: '' });
    expect(checkInput(timelineQuery, { epic: 'e1' })).toEqual({ epic: 'e1' });
    expect(checkInput(keepWarmQuery, {})).toEqual({ ttl: 60 });
    expect(checkInput(keepWarmQuery, { ttl: '50', task: 'a' })).toEqual({ ttl: 50, task: 'a' });
  });

  it.each([
    [totalsQuery, {}, '"by" is required'],
    [totalsQuery, { by: 'nonsense' }, '"by" must be one of [task, epic, step, level, backlog]'],
    [totalsQuery, { by: ['task', 'step'] }, '"by" must be a string'],
    [totalsQuery, { by: 'task', step: ['a', 'b'] }, '"step" must be a string'],
    [totalsQuery, { by: 'task', epic: 'e' }, '"epic" is not allowed'],
    [timelineQuery, {}, 'must contain at least one of [task, step, epic]'],
    [timelineQuery, { task: 'a', step: 'plan' }, 'contains a conflict between exclusive peers'],
    [timelineQuery, { task: ['a', 'b'] }, '"task" must be a string'],
    [timelineQuery, { task: 'a', by: 'x' }, '"by" is not allowed'],
    [keepWarmQuery, { ttl: '0' }, '"ttl" must be greater than or equal to 1'],
    [keepWarmQuery, { ttl: '10081' }, '"ttl" must be less than or equal to 10080'],
    [keepWarmQuery, { ttl: '1.5' }, '"ttl" must be an integer'],
    [keepWarmQuery, { ttl: ['60', '70'] }, '"ttl" must be a number'],
    [keepWarmQuery, { task: ['a', 'b'] }, '"task" must be a string'],
    [keepWarmQuery, { epic: ['a', 'b'] }, '"epic" must be a string'],
    [keepWarmQuery, { step: ['a', 'b'] }, '"step" must be a string'],
    [keepWarmQuery, { scope: 'a' }, '"scope" is not allowed'],
  ])('refuse %#, naming the field', (schema, query, message) => {
    expect(() => checkInput(schema, query)).toThrow(message);
  });
});
