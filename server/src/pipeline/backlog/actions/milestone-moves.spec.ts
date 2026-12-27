import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { actionsHarness } from '../main/backlog.spec-helpers';

type Harness = Awaited<ReturnType<typeof actionsHarness>>;

/** A backlog of `ada` with `count` proposed milestones. */
async function withMilestones(count: number, body: (harness: Harness) => Promise<void>) {
  const harness = await actionsHarness();
  try {
    await harness.actions.createBacklog('ada', { name: 'shop', repositories: ['web'], mergeMode: 'green' });
    for (let index = 1; index <= count; index += 1) {
      await harness.actions.proposeMilestone('ada', 'shop', { title: `Part ${index}`, goal: '' });
    }
    await body(harness);
  } finally {
    await harness.close();
  }
}

const links = async (harness: Harness) =>
  (await harness.queries.view('shop')).milestones.map((milestone) => milestone.queuedAfter);

/** A task of `milestone` that needs the tasks in `depends`, in a file of its own unless `file` names one. */
const task = (id: string, milestone: number, depends: string[] = [], file = `${id}.ts`) => ({
  id,
  title: id,
  description: id,
  repositories: ['web'],
  files: [file],
  milestone,
  depends,
});

describe('MilestoneMoves', () => {
  it('relinks the queued milestones: after another, and first behind the active one', () =>
    withMilestones(4, async (harness) => {
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runMilestone('ada', 'shop', 2);
      await harness.actions.runMilestone('ada', 'shop', 3);
      await harness.actions.runMilestone('ada', 'shop', 4);
      expect(await links(harness)).toEqual([null, 1, 2, 3]);

      await harness.actions.moveMilestone('ada', 'shop', 2, { after: 4 });
      expect(await links(harness)).toEqual([null, 4, 1, 3]);
      await harness.actions.moveMilestone('ada', 'shop', 4, { after: null });
      expect(await links(harness)).toEqual([null, 3, 4, 1]);
    }));

  it('makes the file chain again from the new order: the old edge goes, the reverse one is made and told once', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      const part = (id: string, milestone: number) => ({
        id,
        title: id,
        description: `Do ${id}`,
        repositories: ['web'],
        files: ['x.ts'],
        milestone,
      });
      await harness.actions.addTasks('ada', 'shop', [part('two', 2), part('three', 3)]);
      const dependsOf = async () =>
        Object.fromEntries((await harness.backlogs.tasks(1)).map((record) => [record.slug, record.depends]));
      expect(await dependsOf()).toEqual({ two: [], three: ['two'] });

      await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });

      expect(await dependsOf()).toEqual({ two: ['three'], three: [] });
      expect((await harness.backlogs.decisions(1)).map(({ text }) => text)).toEqual([
        'three depends on two: both change x.ts',
        'two depends on three: both change x.ts',
      ]);
    }));

  it('relinks the proposed milestones among themselves and leaves the first with no link', () =>
    withMilestones(3, async (harness) => {
      await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });
      expect(await links(harness)).toEqual([3, 1, null]);
      await harness.actions.moveMilestone('ada', 'shop', 3, { after: 2 });
      expect(await links(harness)).toEqual([null, 1, 2]);
    }));

  it('records a move milestone event with the milestone and the place it went to', () =>
    withMilestones(3, async (harness) => {
      await harness.actions.moveMilestone('ada', 'shop', 2, { after: null });
      await harness.actions.moveMilestone('ada', 'shop', 1, { after: 2 });
      const events = (await harness.actionEvents('shop')).filter((event) => event.facts.action === 'move milestone');
      expect(events.map((event) => [event.facts.milestone, event.facts.after, event.facts.who])).toEqual([
        ['M2', 'first', 'ada'],
        ['M1', 'M2', 'ada'],
      ]);
    }));

  it('refuses a person who does not own the backlog, and writes nothing', () =>
    withMilestones(2, async (harness) => {
      await expect(harness.actions.moveMilestone('bob', 'shop', 2, { after: null })).rejects.toThrow(
        ForbiddenException,
      );
      expect(await links(harness)).toEqual([null, null]);
      expect((await harness.actionEvents('shop')).filter((event) => event.facts.action === 'move milestone')).toEqual(
        [],
      );
    }));

  it('refuses a milestone that an accept has just made active, and leaves it active', () =>
    withMilestones(2, async (harness) => {
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runMilestone('ada', 'shop', 2);
      const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
      const [one] = await harness.backlogs.milestones(backlog.id);
      await harness.backlogs.saveMilestone({ ...one, status: 'accepted' });
      await harness.backlogs.saveMilestone({
        ...(await harness.backlogs.milestones(backlog.id))[1],
        status: 'active',
        queuedAfterId: null,
      });
      await expect(harness.actions.moveMilestone('ada', 'shop', 2, { after: null })).rejects.toThrow(ConflictException);
      expect((await harness.queries.view('shop')).milestones.map((milestone) => milestone.status)).toEqual([
        'accepted',
        'active',
      ]);
    }));

  it('refuses an active or accepted milestone, a wrong after and a visitor, and writes nothing', () =>
    withMilestones(3, async (harness) => {
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runMilestone('ada', 'shop', 2);
      await expect(harness.actions.moveMilestone('ada', 'shop', 1, { after: null })).rejects.toThrow(ConflictException);
      await expect(harness.actions.moveMilestone('ada', 'shop', 2, { after: 3 })).rejects.toThrow(ConflictException);
      await expect(harness.actions.moveMilestone('ada', 'shop', 2, { after: 2 })).rejects.toThrow(ConflictException);
      await expect(harness.actions.moveMilestone('ada', 'shop', 3, { after: 9 })).rejects.toThrow(NotFoundException);
      await expect(harness.actions.moveMilestone(null, 'shop', 3, { after: null })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(await links(harness)).toEqual([null, 1, null]);
    }));

  it('refuses to move a needed queued milestone behind the one that needs it, and keeps the links', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2), task('three', 3, ['two'])]);
      await expect(harness.actions.moveMilestone('ada', 'shop', 2, { after: 3 })).rejects.toThrow(
        'M3 cannot start before M2',
      );
      expect(await links(harness)).toEqual([null, 1, 2]);
    }));

  it('refuses to move the needing milestone ahead of the one it needs, and keeps the links', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2), task('three', 3, ['two'])]);
      await expect(harness.actions.moveMilestone('ada', 'shop', 3, { after: null })).rejects.toThrow(
        'M3 cannot start before M2',
      );
      expect(await links(harness)).toEqual([null, 1, 2]);
    }));

  it('refuses a move that queues the moved milestone before one it needs, though that need was stored before the move', () =>
    withMilestones(4, async (harness) => {
      for (const number of [1, 2, 3, 4]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [task('four', 4)]);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2, ['four'])]);
      await expect(harness.actions.moveMilestone('ada', 'shop', 2, { after: 3 })).rejects.toThrow(
        'M2 cannot start before M4',
      );
      expect(await links(harness)).toEqual([null, 1, 2, 3]);
    }));

  it('lets a move of a queued milestone through once the milestone it needs is accepted', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [task('one', 1), task('three', 3, ['one'])]);
      await harness.actions.skipTask('ada', 'shop', 'one');
      await harness.actions.acceptMilestone('ada', 'shop', 1);
      await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });
      expect(await links(harness)).toEqual([null, null, 2]);
    }));

  it('lets a move keep the order of the queue', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2), task('three', 3, ['two'])]);
      await harness.actions.moveMilestone('ada', 'shop', 2, { after: null });
      expect(await links(harness)).toEqual([null, 1, 2]);
    }));

  it('lets a queued milestone go ahead of another once the milestone it needs is active', () =>
    withMilestones(3, async (harness) => {
      await harness.actions.runMilestone('ada', 'shop', 2);
      await harness.actions.runMilestone('ada', 'shop', 1);
      await harness.actions.runMilestone('ada', 'shop', 3);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2), task('three', 3, ['two'])]);
      await harness.actions.moveMilestone('ada', 'shop', 3, { after: null });
      expect(await links(harness)).toEqual([3, null, 2]);
    }));

  it('refuses nothing that only a chain edge makes, and makes the chain again from the move', () =>
    withMilestones(3, async (harness) => {
      for (const number of [1, 2, 3]) await harness.actions.runMilestone('ada', 'shop', number);
      await harness.actions.addTasks('ada', 'shop', [
        task('two', 2, [], 'shared.ts'),
        task('three', 3, [], 'shared.ts'),
      ]);
      await harness.actions.moveMilestone('ada', 'shop', 2, { after: 3 });
      expect(await links(harness)).toEqual([null, 3, 1]);
      const depends = Object.fromEntries(
        (await harness.backlogs.tasks(1)).map((record) => [record.slug, record.depends]),
      );
      expect(depends).toEqual({ two: ['three'], three: [] });
    }));

  it('lets a move through that repairs one of two stored bad pairs and makes no new one', () =>
    withMilestones(4, async (harness) => {
      for (const number of [1, 2, 3, 4]) await harness.actions.runMilestone('ada', 'shop', number);
      // Tasks added after the milestones are queued: three needs four, and two needs three, both queued later.
      await harness.actions.addTasks('ada', 'shop', [task('four', 4)]);
      await harness.actions.addTasks('ada', 'shop', [task('three', 3, ['four'])]);
      await harness.actions.addTasks('ada', 'shop', [task('two', 2, ['three'])]);
      await harness.actions.moveMilestone('ada', 'shop', 4, { after: 2 });
      expect(await links(harness)).toEqual([null, 1, 4, 2]);
    }));

  it('lets a move of a proposed milestone put it behind one that needs it', () =>
    withMilestones(2, async (harness) => {
      await harness.actions.addTasks('ada', 'shop', [task('one', 1), task('two', 2, ['one'])]);
      await harness.actions.moveMilestone('ada', 'shop', 1, { after: 2 });
      expect(await links(harness)).toEqual([2, null]);
    }));
});
