import 'reflect-metadata';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { bootPlanner, type PlannerBoot } from './planner-faults.spec-helpers';

const FIX = {
  id: 'fix-e2e',
  title: 'Fix the flaky e2e test',
  description: 'Today: nothing.\nMake the e2e test stop racing.',
  repositories: ['demo'],
  files: ['src/fix-e2e.ts'],
  proof: ['fix-e2e.spec.ts'],
  depends: [] as string[],
  tunesChecks: 'demo',
};

const PLAIN = {
  id: 'plain',
  title: 'Plain task',
  description: 'Today: nothing.\nDo plain.',
  repositories: ['demo'],
  files: ['src/plain.ts'],
  proof: ['plain.spec.ts'],
  depends: [] as string[],
};

describe('a fix task of a flaky check takes the active milestone and starts by itself', () => {
  let boot: PlannerBoot;

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is placed first in the active milestone and starts, while a task with no mark waits for its owner', async () => {
    boot = await bootPlanner();
    const id = await boot.backlogWithTask();
    // M1 is active, as the scheduler's pass makes it once it has a task: a fix task takes the active milestone.
    const backlogs = boot.flow.app.app.get(BacklogRepository);
    await backlogs.transaction(async (writers) => {
      const [first] = await writers.milestones(id);
      await writers.saveMilestone({ ...first, status: 'active', queuedAfterId: null });
    });
    boot.answers.push({
      block: { say: 'Adding the fix first.', actions: [{ action: 'addTasks', tasks: [FIX, PLAIN] }] },
    });

    await boot.say('Add the fix for the flaky unit check.');
    await boot.flow.app.settled();

    const milestone = (await backlogs.milestones(id)).find((item) => item.number === 1)!;
    const tasks = await backlogs.tasks(id);
    const bySlug = (slug: string) => tasks.find((task) => task.slug === slug)!;
    expect(bySlug('fix-e2e').milestoneId).toBe(milestone.id);
    expect(bySlug('fix-e2e').position).toBeLessThan(bySlug('a').position);
    expect(bySlug('plain').milestoneId).toBeNull();

    await boot.flow.backlog().scheduler.tick();
    await boot.flow.app.settled();

    const started = await backlogs.tasks(id);
    expect(started.find((task) => task.slug === 'fix-e2e')!.runKey).not.toBeNull();
    expect(started.find((task) => task.slug === 'plain')!.runKey).toBeNull();
  });
});
