import type { PipelineSnapshot } from '../../integrations/code-host/code-host';
import { pipelineOf } from '../../testing/fakes/fake-backlog-host';
import { events, withHarness } from './events.spec-helpers';

/** A failed pipeline of one run whose job `jobId` failed before the project's own steps ran. */
function outageOf(jobId: number): PipelineSnapshot {
  const job = { id: jobId, name: 'cycles', stage: '', status: 'failed', allowFailure: false, failedBeforeSteps: true };
  const check = {
    id: jobId,
    name: 'cycles',
    app: '',
    status: 'failed' as const,
    durationMs: 1000,
    url: '',
    summary: '',
    annotations: [],
    workflow: true,
    counts: true,
  };
  return { ...pipelineOf('failed', [check]), jobs: [job], runs: [{ id: 9, status: 'failed', url: '', jobs: [job] }] };
}

describe('BacklogEvents mains', () => {
  it('writes main-red once per head and main-green only after a main-red', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a');
      h.setMain('web', 'green');
      await h.tick();
      expect(await events(h, id, 'main-green')).toEqual([]);

      h.fake.setHead('acme/web', 'head-red');
      h.setMain('web', 'red');
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-red')).toMatchObject([{ facts: { repository: 'web', head: 'head-red' } }]);

      h.setMain('web', 'pending');
      await h.tick();
      expect(await events(h, id, 'main-green')).toEqual([]);

      h.fake.setHead('acme/web', 'head-1');
      h.setMain('web', 'green');
      await h.tick();
      await h.tick();
      h.fake.setHead('acme/web', 'head-2');
      h.setMain('web', 'green');
      await h.tick();
      expect(await events(h, id, 'main-green')).toMatchObject([{ facts: { repository: 'web', head: 'head-1' } }]);

      h.fake.setHead('acme/web', 'head-3');
      h.setMain('web', 'red');
      await h.tick();
      h.fake.setHead('acme/web', 'head-4');
      h.setMain('web', 'green');
      await h.tick();
      expect(await events(h, id, 'main-green')).toHaveLength(2);
    }));

  it('re-runs a main whose CI did not run the project steps, holds the merge, and sends main-red when the re-runs fail the same way', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      h.fake.setPipeline('acme/web', outageOf(4));

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-red')).toEqual([]);
      expect(await events(h, id, 'task-merged')).toEqual([]);
      expect(h.fake.reruns).toEqual([]);

      h.db.clock.advance(60_000);
      await h.tick();
      expect(h.fake.reruns).toEqual([{ project: 'acme/web', id: 9 }]);

      h.fake.setPipeline('acme/web', outageOf(5));
      await h.tick();
      h.db.clock.advance(299_000);
      await h.tick();
      expect(h.fake.reruns).toHaveLength(1);
      h.db.clock.advance(1_000);
      await h.tick();
      expect(h.fake.reruns).toHaveLength(2);
      expect(await events(h, id, 'main-red')).toEqual([]);

      h.fake.setPipeline('acme/web', outageOf(6));
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-red')).toMatchObject([
        { facts: { repository: 'web', head: 'acme/web-head-0', tried: expect.stringContaining('2 of 2 re-runs') } },
      ]);
      expect(await events(h, id, 'task-merged')).toEqual([]);
      expect(h.fake.reruns).toHaveLength(2);

      h.fake.setPipeline('acme/web', pipelineOf('success', []));
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'task-merged')).toMatchObject([{ facts: { slug: 'a' } }]);
      expect(h.fake.reruns).toHaveLength(2);
    }));

  it('merges a task when the CI of a red main passes on the same head', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      h.setMain('web', 'red');
      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-red')).toMatchObject([
        { facts: { repository: 'web', head: 'acme/web-head-0' } },
      ]);
      expect(await events(h, id, 'task-merged')).toEqual([]);

      h.setMain('web', 'green');
      await h.tick();
      await h.tick();

      expect(await events(h, id, 'task-merged')).toMatchObject([{ facts: { slug: 'a' } }]);
    }));

  it('lets a task merge when the re-run of an outage main turns green, with no main-red', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      await h.seedTask(id, 'a', { runKey: 'a-1' });
      await h.seedDoneRun('a-1', [{ repo: 'web', iid: 5 }]);
      h.fake.setPipeline('acme/web', outageOf(4));
      await h.tick();
      h.db.clock.advance(60_000);
      await h.tick();
      expect(h.fake.reruns).toHaveLength(1);

      h.fake.setPipeline('acme/web', pipelineOf('success', []));
      await h.tick();
      await h.tick();

      expect(await events(h, id, 'task-merged')).toMatchObject([{ facts: { slug: 'a' } }]);
      expect(await events(h, id, 'main-red')).toEqual([]);
    }));

  it('writes main-green after a red main whose fix task merged as the last open task, also once the milestone is accepted', () =>
    withHarness(async (h) => {
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      h.setMain('web', 'red');
      await h.seedTask(id, 'fix', { milestoneId: milestone, fixesMain: 'web', files: [] });

      await h.tick();
      await h.tick();
      expect(await events(h, id, 'main-red')).toHaveLength(1);

      await h.backlogs.saveTask({ ...(await h.task(id, 'fix')), status: 'merged' });
      h.setMain('web');
      await h.backlogs.saveMilestone({ ...(await h.backlogs.milestones(id))[0], status: 'accepted' });
      await h.tick();
      await h.tick();

      expect((await h.backlogs.tasks(id)).map((task) => task.status)).toEqual(['merged']);
      expect(await events(h, id, 'main-green')).toMatchObject([{ facts: { repository: 'web' } }]);
      expect(await events(h, id, 'main-green')).toHaveLength(1);
    }));

  it('reads no main of a backlog with an accepted milestone, no open task and no red main', () =>
    withHarness(async (h) => {
      h.setMain('web');
      const id = (await h.seedBacklog('one')).id as number;
      const milestone = (await h.seedMilestone(id, 1, 'accepted')).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });
      h.fake.calls.length = 0;

      await h.tick();

      expect(h.fake.calls.filter((call) => call.name === 'readDefaultHead')).toEqual([]);
    }));

  it('reads no main of a paused backlog, even with a red newest main event and a merged task in its active milestone', () =>
    withHarness(async (h) => {
      h.setMain('web', 'red');
      const id = (await h.seedBacklog('one', { paused: true })).id as number;
      const milestone = (await h.seedMilestone(id, 1)).id as number;
      await h.seedTask(id, 'a', { milestoneId: milestone, status: 'merged' });
      await h.backlogs.recordEvent(id, 'main-red:web:head-0', 'main-red', { repository: 'web', head: 'head-0' });
      h.fake.calls.length = 0;

      await h.tick();

      expect(h.fake.calls.filter((call) => call.name === 'readDefaultHead')).toEqual([]);
    }));
});
