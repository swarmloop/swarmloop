import 'reflect-metadata';
import { REASON, SKIPPED_NOTE } from '../contract/states/run-state';
import { renderProjects } from '../config/agents/checkout-path';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { plannedReason } from '../history/backlog/task-rows';
import { RunRepository } from '../history/runs/run.repository';
import { writeRunState } from '../history/run-state';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import type { DatabaseMeter } from '../api/database-meter.spec-helpers';
import { LiveHub } from '../live/live.hub';
import { meterOf } from './page-load.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const AT = '2026-11-30T10:00:00Z';
const SHIPPED = { merged: { demo: { sha: 'abc', by: 'person', at: AT, url: 'https://host.example/pull/1' } } };

type Kind = 'open' | 'merged' | 'skipped' | 'skipped-unstarted';

describe('one backlog pass reads the runs of the open tasks, not of the settled ones', () => {
  let app: TestApp;
  let meter: DatabaseMeter;
  let backlogId: number;
  let milestoneId: number;
  let position = 0;

  beforeAll(async () => {
    app = await createTestApp();
    meter = meterOf(app);
    const backlogs = app.app.get(BacklogRepository);
    const backlog = await backlogs.saveBacklog({
      name: 'shop',
      owner: 'test-admin',
      repositories: ['demo'],
      mergeMode: 'ok',
      paused: false,
      createdAt: AT,
    });
    backlogId = backlog.id as number;
    const milestone = await backlogs.saveMilestone({
      backlogId,
      number: 1,
      title: 'Milestone 1',
      goal: 'Ship it.',
      status: 'active',
      createdAt: AT,
    });
    milestoneId = milestone.id as number;
  });

  afterAll(async () => {
    await app.close();
  });

  /** A task is its run's row: this one is inserted in the state its kind says, with no flow of its own. */
  async function addTask(slug: string, kind: Kind): Promise<void> {
    position += 1;
    const runs = app.app.get(RunRepository);
    const run = Object.assign(runs.newWaitingRun(`T-${slug}`, null, 'test-admin'), {
      backlogId,
      milestoneId,
      taskId: slug,
      position,
      title: `Task ${slug}`,
      prompt: `Do ${slug}`,
      projects: renderProjects(['demo']),
      files: JSON.stringify([`src/${slug}.ts`]),
      taskStatus: kind === 'merged' ? 'merged' : kind === 'open' ? null : 'skipped',
      merged: kind === 'merged' ? JSON.stringify({ demo: 'abc' }) : '{}',
    });
    if (kind === 'open') writeRunState(run, { status: 'running', currentStep: 'implement' });
    if (kind === 'merged') writeRunState(run, { status: 'done', currentStep: 'done', doneAt: AT, merge: SHIPPED });
    if (kind === 'skipped')
      writeRunState(run, { status: 'done', reason: { code: REASON.skipped, message: SKIPPED_NOTE } });
    if (kind === 'skipped-unstarted')
      writeRunState(run, { status: 'waiting', reason: plannedReason('waiting for the backlog') });
    await runs.insertRun(run);
  }

  /** Tasks stored as if before the server ran: the dashboard is not told of the rows, so no estimate or figure is worked out for them. */
  async function stored(kinds: [string, number, Kind[]][]): Promise<void> {
    const quiet = jest.spyOn(app.app.get(LiveHub), 'changed').mockImplementation(() => undefined);
    try {
      for (const [prefix, count, each] of kinds) {
        for (let at = 0; at < count; at += 1) await addTask(`${prefix}-${at}`, each[at % each.length]);
      }
    } finally {
      quiet.mockRestore();
    }
  }

  /** The statements of one scheduler pass, after two passes that settle what the first one writes. */
  async function passStatements(): Promise<number> {
    const scheduler = app.app.get(BacklogScheduler);
    await scheduler.tick();
    await scheduler.tick();
    await app.settled();
    const { statements } = await meter.measure(async () => {
      await scheduler.tick();
      await app.settled();
    });
    return statements;
  }

  it('runs the same statements with 20 settled tasks as with 400, and more with more open tasks', async () => {
    await stored([
      ['open', 5, ['open']],
      ['few', 19, ['merged', 'skipped']],
      ['unstarted', 1, ['skipped-unstarted']],
    ]);
    const few = await passStatements();

    await stored([['many', 380, ['merged', 'skipped']]]);
    const many = await passStatements();
    expect(many).toBe(few);

    await stored([['more', 5, ['open']]]);
    expect(await passStatements()).toBeGreaterThan(many);
  });
});
