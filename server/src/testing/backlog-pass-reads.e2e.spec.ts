import 'reflect-metadata';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import type { DatabaseMeter } from '../api/database-meter.spec-helpers';
import { meterOf } from './page-load.spec-helpers';
import { insertTask, storedQuietly, type StoredKind } from './stored-tasks.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const AT = '2026-11-30T10:00:00Z';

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

  /** Tasks stored as if before the server ran: the dashboard is not told of the rows, so no estimate or figure is worked out for them. */
  async function stored(kinds: [string, number, StoredKind[]][]): Promise<void> {
    await storedQuietly(app, async () => {
      for (const [prefix, count, each] of kinds) {
        for (let at = 0; at < count; at += 1) {
          const slug = `${prefix}-${at}`;
          position += 1;
          await insertTask(app, {
            backlogId,
            milestoneId,
            slug,
            key: `T-${slug}`,
            position,
            kind: each[at % each.length],
          });
        }
      }
    });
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
