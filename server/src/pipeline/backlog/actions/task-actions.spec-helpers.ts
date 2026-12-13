import { writeRunState } from '../../../history/run-state';
import { actionsHarness } from '../main/backlog.spec-helpers';

export type Harness = Awaited<ReturnType<typeof actionsHarness>>;

export async function withActions(body: (harness: Harness) => Promise<void>) {
  const harness = await actionsHarness();
  try {
    await harness.actions.createBacklog('ada', { name: 'shop', repositories: ['web', 'server'], mergeMode: 'green' });
    await body(harness);
  } finally {
    await harness.close();
  }
}

export const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  description: `Do ${id}`,
  repositories: ['web'],
  files: [`${id}.ts`],
  ...extra,
});

export async function tasksOf(harness: Harness) {
  const backlog = (await harness.backlogs.findBacklog('shop')) as { id: number };
  return harness.backlogs.tasks(backlog.id);
}

/** The run of a task leaves the wait for the backlog: the start command has taken it. */
export async function startRun(harness: Harness, key: string) {
  await harness.runs.change(key, (run) => writeRunState(run, { status: 'waiting' }));
}

/** Adds a task and starts its run; returns the run's key. */
export async function started(harness: Harness, slug: string) {
  await harness.actions.addTasks('ada', 'shop', [task(slug)]);
  const record = (await tasksOf(harness)).find((other) => other.slug === slug)!;
  await startRun(harness, record.key);
  return record.key;
}
