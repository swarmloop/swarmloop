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
});
