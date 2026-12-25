import 'reflect-metadata';
import { onOperationEnd, inOperation } from '../core/runtime/operation';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import { countQueries } from './query-count.spec-helpers';
import { insertTask, storedQuietly, type StoredKind } from './stored-tasks.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const AT = '2026-11-30T10:00:00Z';
const BACKLOGS = ['shop', 'blog', 'docs'];

/** What a pass sends before it changes anything, and what each run or repository it changes adds. */
const PASS_BUDGET = 15;
const PER_CHANGE = 2;

describe('one backlog pass sends the same queries whatever the number of open tasks', () => {
  let app: TestApp;
  const backlogs: { id: number; milestoneId: number }[] = [];
  let position = 0;

  beforeAll(async () => {
    // One place for the whole server: the planned tasks wait for it, so no counted pass starts a task.
    app = await createTestApp({ env: { BACKLOG_PARALLEL: '1' } });
    const repository = app.app.get(BacklogRepository);
    for (const name of BACKLOGS) {
      const backlog = await repository.saveBacklog({
        name,
        owner: 'test-admin',
        repositories: ['demo'],
        mergeMode: 'ok',
        paused: false,
        createdAt: AT,
      });
      const id = backlog.id as number;
      const milestone = await repository.saveMilestone({
        backlogId: id,
        number: 1,
        title: 'Milestone 1',
        goal: 'Ship it.',
        status: 'active',
        createdAt: AT,
      });
      backlogs.push({ id, milestoneId: milestone.id as number });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  /** Tasks stored as if before the server ran: the dashboard is not told of the rows, so no estimate or figure is worked out for them. */
  async function stored(prefix: string, perBacklog: number, kinds: StoredKind[]): Promise<void> {
    await storedQuietly(app, async () => {
      for (const { id, milestoneId } of backlogs) {
        for (let at = 0; at < perBacklog; at += 1) {
          const slug = `${prefix}-${id}-${at}`;
          position += 1;
          await insertTask(app, {
            backlogId: id,
            milestoneId,
            slug,
            key: `T-${slug}`,
            position,
            kind: kinds[at % kinds.length],
          });
        }
      }
    });
  }

  /** One scheduler pass, counted as the operation the server runs it in, after two passes that settle what the first one writes. */
  async function countedPass(): Promise<{ statements: number; changed: number; findings: unknown[] }> {
    const scheduler = app.app.get(BacklogScheduler);
    await scheduler.tick();
    await scheduler.tick();
    await app.settled();
    let changed = 0;
    const stop = onOperationEnd((report) => {
      if (report.name === 'backlog pass') changed = report.changed.length;
    });
    try {
      const counted = await countQueries(app.app, async () => {
        await inOperation({ kind: 'pass', name: 'backlog pass' }, () => scheduler.tick());
        await app.settled();
      });
      return { statements: counted.statements, changed, findings: counted.findings };
    } finally {
      stop();
    }
  }

  it('counts the same statements with 5 open tasks of each backlog as with 50, inside the pass budget and with no finding', async () => {
    await stored('open', 5, ['planned', 'open', 'merge-wait', 'main-wait', 'epic']);
    await stored('settled', 6, ['merged', 'skipped', 'skipped-unstarted']);
    const few = await countedPass();

    await stored('more', 45, ['planned', 'open', 'merge-wait', 'main-wait', 'epic']);
    await stored('older', 127, ['merged', 'skipped']);
    const many = await countedPass();

    expect(many.statements).toBe(few.statements);
    for (const pass of [few, many]) {
      expect(pass.statements).toBeLessThanOrEqual(PASS_BUDGET + PER_CHANGE * pass.changed);
      expect(pass.findings).toEqual([]);
    }
  });
});
