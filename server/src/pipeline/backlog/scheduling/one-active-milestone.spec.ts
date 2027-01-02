import { OneActiveMilestone } from './one-active-milestone';
import { backlogHarness } from '../main/backlog.spec-helpers';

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

const statuses = async (h: Harness, id: number) =>
  (await h.backlogs.milestones(id)).map((milestone) => [milestone.status, milestone.queuedAfterId]);

const run = async (h: Harness) => new OneActiveMilestone(h.backlogs).run(await h.passState());

/** A milestone of the backlog with one task of the given status; none when `status` is null. */
async function seedMilestone(
  h: Harness,
  id: number,
  number: number,
  status: 'active' | 'queued',
  task: 'merged' | 'waiting' | null,
  queuedAfterId: number | null = null,
): Promise<number> {
  const milestone = await h.seedMilestone(id, number, status);
  if (queuedAfterId !== null) await h.backlogs.saveMilestone({ ...milestone, queuedAfterId });
  if (task !== null) await h.seedTask(id, `t${number}`, { milestoneId: milestone.id as number, status: task });
  return milestone.id as number;
}

describe('OneActiveMilestone', () => {
  it('keeps the lower of two active milestones and queues the higher behind it', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const first = await seedMilestone(h, id, 1, 'active', 'waiting');
      await seedMilestone(h, id, 2, 'active', 'waiting');
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['active', null],
        ['queued', first],
      ]);
    }));

  it('makes one chain of two active milestones that each have a queue, and accepting each starts the next', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const ids: number[] = [];
      for (const number of [1, 2, 3, 4]) {
        const milestone = await h.seedMilestone(id, number, number <= 2 ? 'active' : 'queued');
        ids.push(milestone.id as number);
        await h.seedTask(id, `done-${number}`, { milestoneId: milestone.id as number, status: 'merged' });
      }
      for (const [index, after] of [
        [2, 0],
        [3, 1],
      ]) {
        const queued = (await h.backlogs.milestones(id))[index];
        await h.backlogs.saveMilestone({ ...queued, queuedAfterId: ids[after] });
      }
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['active', null],
        ['queued', ids[2]],
        ['queued', ids[0]],
        ['queued', ids[1]],
      ]);
      for (const [accepted, next] of [
        [1, 3],
        [3, 2],
        [2, 4],
      ]) {
        await h.actions.acceptMilestone('ada', 'one', accepted);
        const stored = await h.backlogs.milestones(id);
        expect(stored.find((milestone) => milestone.number === next)?.status).toBe('active');
      }
      await h.actions.acceptMilestone('ada', 'one', 4);
      expect((await statuses(h, id)).map(([status]) => status)).toEqual([
        'accepted',
        'accepted',
        'accepted',
        'accepted',
      ]);
    }));

  it('writes nothing for a backlog with one active milestone, and nothing on a second run', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const first = await seedMilestone(h, id, 1, 'active', 'waiting');
      await seedMilestone(h, id, 2, 'queued', null, first);
      await run(h);
      const expected = [
        ['active', null],
        ['queued', first],
      ];
      expect(await statuses(h, id)).toEqual(expected);
      await run(h);
      expect(await statuses(h, id)).toEqual(expected);
    }));

  it('passes over an empty queued head, which takes its turn behind the active one once it has a task', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const empty = await seedMilestone(h, id, 1, 'queued', null);
      const filled = await seedMilestone(h, id, 2, 'queued', 'waiting', empty);
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['queued', filled],
        ['active', null],
      ]);
      await h.seedTask(id, 'late', { milestoneId: empty });
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['queued', filled],
        ['active', null],
      ]);
    }));

  it('puts a stored active milestone with no task back in the queue, first in it', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const empty = await seedMilestone(h, id, 1, 'active', null);
      const next = await seedMilestone(h, id, 2, 'queued', null, empty);
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['queued', null],
        ['queued', empty],
      ]);
      await h.seedTask(id, 'first', { milestoneId: next });
      await run(h);
      expect(await statuses(h, id)).toEqual([
        ['queued', next],
        ['active', null],
      ]);
    }));

  it('starts the next milestone with a task when the last task of the active one moves out, and none when no other has one', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const first = await seedMilestone(h, id, 1, 'active', 'waiting');
      await seedMilestone(h, id, 2, 'queued', 'waiting', first);
      const only = await h.task(id, 't1');
      await h.backlogs.saveTask({ ...only, milestoneId: null });
      await run(h);
      expect((await statuses(h, id)).map(([status]) => status)).toEqual(['queued', 'active']);
      await h.backlogs.saveTask({ ...(await h.task(id, 't2')), milestoneId: null });
      await run(h);
      expect((await statuses(h, id)).map(([status]) => status)).toEqual(['queued', 'queued']);
    }));

  it('makes a queued milestone whose tasks have all merged active', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      await seedMilestone(h, id, 1, 'queued', 'merged');
      await run(h);
      expect(await statuses(h, id)).toEqual([['active', null]]);
    }));
});
