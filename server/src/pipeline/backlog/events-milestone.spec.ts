import { events, withHarness } from './events.spec-helpers';

describe('BacklogEvents', () => {
  it('closes a requirement when its last covering task merges, and readies the milestone once its last requirement closes', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedRequirement(milestone, 'M1.R1');
      await h.seedRequirement(milestone, 'M1.R2');
      await h.seedTask(id, 'a', { milestoneId: milestone, covers: ['M1.R1'], runKey: 'a-1' });
      await h.seedTask(id, 'b', { milestoneId: milestone, covers: ['M1.R1', 'M1.R2'], runKey: 'b-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      await h.seedDoneRun('b-1', [{ repo: 'web', iid: 6 }]);
      h.fake.refuseMerge('acme/web', 6, 'branch protected');
      await h.tick();
      expect(await events(h, id, 'requirement-ready')).toEqual([]);

      h.fake.refuseMerge('acme/web', 6, null);
      h.setMain('web');
      await h.tick();
      h.setMain('web');
      await h.tick();
      await h.tick();

      const statuses = (await h.backlogs.requirements(id)).map((requirement) => requirement.status);
      expect(statuses).toEqual(['closed', 'closed']);
      expect(await events(h, id, 'requirement-ready')).toHaveLength(2);
      expect(await events(h, id, 'milestone-ready')).toMatchObject([{ facts: { milestone: '1' } }]);
      expect((await h.backlogs.milestones(id))[0].status).toBe('active');
    }));

  it('raises milestone-ready once for an active milestone whose tasks are all merged or skipped and that has no requirements', () =>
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

  it('leaves a requirement no task covers open, and its milestone not ready', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedRequirement(milestone, 'M1.R1');
      await h.seedTask(id, 'a', { milestoneId: milestone, runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);

      await h.tick();
      await h.tick();

      expect((await h.backlogs.requirements(id))[0].status).toBe('open');
      expect(await events(h, id, 'requirement-ready')).toEqual([]);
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

  it('closes the requirement of a merged task whose main is pending, and readies the milestone only once the main reads green', () =>
    withHarness(async (h) => {
      h.setMain('web', 'pending');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedRequirement(milestone, 'M1.R1');
      await h.seedTask(id, 'a', { milestoneId: milestone, covers: ['M1.R1'], status: 'merged' });

      await h.tick();
      await h.tick();
      expect((await h.backlogs.requirements(id))[0].status).toBe('closed');
      expect(await events(h, id, 'requirement-ready')).toHaveLength(1);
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
});
