import { events, withHarness } from './events.spec-helpers';

describe('BacklogEvents', () => {
  it('readies the milestone once its last task merges', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, runKey: 'a-1' });
      await h.seedTask(id, 'b', { milestoneId: milestone, runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }]);
      h.fake.refuseMerge('acme/web', 6, 'branch protected');
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toEqual([]);

      h.fake.refuseMerge('acme/web', 6, null);
      h.setMain('web');
      await h.tick();
      h.setMain('web');
      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
      expect((await h.backlogs.milestones(id))[0].status).toBe('active');
    }));

  it('raises milestone-ready once for an active milestone whose tasks are all merged or skipped', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });
      await h.seedTask(id, 'b', { milestoneId: milestone, status: 'skipped' });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
    }));

  it('does not ready a milestone that has no task', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedMilestone(id, 1);

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toEqual([]);
    }));

  it('tells main-red after the last merge of the active milestone, and readies it once the fix task merges and main is green', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.tick();
      await h.tick();

      h.setMain('web', 'red');
      await h.tick();
      expect(await events(h, id, 'main-red')).toHaveLength(1);
      expect(await events(h, id, 'milestone-ready')).toEqual([]);

      await h.seedTask(id, 'fix', { milestoneId: milestone, fixesMain: 'web', runKey: 'fix-1' });
      await h.seedDoneRun('fix-1', [{ repo: 'web', iid: 6 }]);
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'task-merged')).toHaveLength(2);

      h.setMain('web');
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-green')).toHaveLength(1);
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);
    }));

  it('readies the milestone of a merged task only once the main reads green', () =>
    withHarness(async (h) => {
      h.setMain('web', 'pending');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toEqual([]);

      h.fake.hostDown('2026-11-12T11:00:00Z');
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toEqual([]);
      h.fake.hostDown(null);

      h.setMain('web');
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);
    }));

  it('readies the milestone of a merged task whose repository has no CI', () =>
    withHarness(async (h) => {
      h.setMain('web', 'no-ci');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
    }));

  it('readies nothing for a paused backlog with a green main, and readies it once the backlog is resumed', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one', { paused: true })).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toEqual([]);

      await h.setPaused('one', false);
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);
    }));

  it('readies the milestone when a merged task names a repository the backlog does not hold, which no pass reads', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged', repositories: ['web', 'docs'] });

      await h.tick();
      await h.tick();

      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
    }));

  /** A milestone of `web` done by one merged task 'a', told once; the tick after main reads pending holds nothing new. */
  async function toldOnce(h: Parameters<Parameters<typeof withHarness>[0]>[0]) {
    h.setMain('web');
    const id = (await h.seedBacklog('one')).id as number;
    const milestone = (await h.seedMilestone(id, 1)).id as number;
    await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });
    await h.tick();
    expect(await events(h, id, 'milestone-ready')).toHaveLength(1);
    return { id, milestone };
  }

  it('raises it again when a task added after the event merges while main is pending and main then turns green', () =>
    withHarness(async (h) => {
      const { id, milestone } = await toldOnce(h);
      await h.seedTask(id, 'fix', { milestoneId: milestone, status: 'waiting' });
      await h.backlogs.saveTask({ ...(await h.task(id, 'fix')), status: 'merged' });
      h.fake.setHead('acme/web', 'merged-head');
      h.setMain('web', 'pending');
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);

      h.setMain('web');
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(2);
    }));

  it('raises it again when the added task is deleted, and when it is moved to the items', () =>
    withHarness(async (h) => {
      const { id, milestone } = await toldOnce(h);
      const added = await h.seedTask(id, 'fix', { milestoneId: milestone });
      await h.tick();
      await h.backlogs.deleteTasks([added.id as number]);
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(2);

      const moved = await h.seedTask(id, 'other', { milestoneId: milestone });
      await h.tick();
      await h.backlogs.saveTask({ ...moved, milestoneId: null });
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(3);
    }));

  it('raises it again for a task moved in from the items, and for none when a pass finds nothing new or a task is edited', () =>
    withHarness(async (h) => {
      const { id, milestone } = await toldOnce(h);
      await h.tick();
      await h.backlogs.saveTask({ ...(await h.task(id, 'a')), title: 'Renamed' });
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);

      const item = await h.seedTask(id, 'item', { milestoneId: null, status: 'skipped' });
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(1);
      await h.backlogs.saveTask({ ...item, milestoneId: milestone });
      await h.tick();
      expect(await events(h, id, 'milestone-ready')).toHaveLength(2);
    }));
});
