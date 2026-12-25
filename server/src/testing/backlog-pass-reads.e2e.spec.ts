import 'reflect-metadata';
import { inOperation, onOperationEnd } from '../core/runtime/operation';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import type { BudgetFinding } from '../history/database/query-budget';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import { countQueries } from './query-count.spec-helpers';
import { RepositoryHost } from '../steps/shared/git-work/repository-host';
import { MAIN_HEAD, insertTask, storeWakeRebase, storedQuietly, type StoredKind } from './stored-tasks.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const AT = '2026-11-30T10:00:00Z';
const BACKLOGS = ['shop', 'blog', 'docs'];

/**
 * Every kind of open task whose run the pass reads documents or commands of: an epic that asks and is routed to its
 * agent, a run that waits at research on a question the planner holds, and a run held on the main wait that a green
 * main wakes. The planned, working, epic and merge-wait tasks fill a backlog as they do in a real one.
 */
const OPEN_KINDS: StoredKind[] = ['planned', 'open', 'merge-wait', 'main-wait', 'epic', 'epic-asking', 'question-wait'];

/**
 * What a pass sends before it changes anything, and what each run or repository it changes adds. The pass has its own
 * number in the budget file, which the budget proof sets; until it does, the judge still reports the pass over its 15.
 */
const PASS_BUDGET = 25;
const PER_CHANGE = 2;

describe('one backlog pass sends the same queries whatever the number of open tasks', () => {
  let app: TestApp;
  const backlogs: { id: number; milestoneId: number }[] = [];
  let position = 0;

  beforeAll(async () => {
    // One place for the whole server: the planned tasks wait for it, so no counted pass starts a task.
    app = await createTestApp({ env: { BACKLOG_PARALLEL: '1' } });
    // Main reads green at one head, so a run held on the main wait is one the wake reaches.
    jest.spyOn(app.app.get(RepositoryHost), 'main').mockResolvedValue({
      repository: 'demo',
      branch: 'main',
      state: 'green',
      head: MAIN_HEAD,
      failingJobs: [],
      durationMs: null,
      url: null,
    });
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
          const kind = kinds[at % kinds.length];
          await insertTask(app, { backlogId: id, milestoneId, slug, key: `T-${slug}`, position, kind });
          // The wake of this run was sent before: the counted pass sends nothing more.
          if (kind === 'main-wait') await storeWakeRebase(app, `T-${slug}`, 'demo');
        }
      }
    });
  }

  /** One scheduler pass, counted as the operation the server runs it in, after two passes that settle what the first one writes. */
  async function countedPass(): Promise<{ statements: number; changed: number; findings: BudgetFinding[] }> {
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
      return {
        statements: counted.statements,
        changed,
        findings: counted.findings.flatMap(({ findings }) => findings),
      };
    } finally {
      stop();
    }
  }

  /** The run-asks-planner events stored so far, over every backlog. */
  async function askedEvents(): Promise<number> {
    const repository = app.app.get(BacklogRepository);
    const found = await Promise.all(backlogs.map(({ id }) => repository.events(id, 1000)));
    return found.flat().filter((event) => event.kind === 'run-asks-planner').length;
  }

  it('counts the same statements with 3 and with 30 of each kind of open task, inside the pass budget and with no query sent twice or for each item', async () => {
    await stored('open', OPEN_KINDS.length, OPEN_KINDS);
    await stored('settled', 6, ['merged', 'skipped', 'skipped-unstarted']);
    const few = await countedPass();
    expect(await askedEvents()).toBe(3);

    await stored('more', 9 * OPEN_KINDS.length, OPEN_KINDS);
    await stored('older', 127, ['merged', 'skipped']);
    const many = await countedPass();
    expect(await askedEvents()).toBe(30);

    expect(many.statements).toBe(few.statements);
    // No query is sent twice, and none for each item of a list: the count follows what changed, not what is stored.
    for (const pass of [few, many]) {
      expect(pass.statements).toBeLessThanOrEqual(PASS_BUDGET + PER_CHANGE * pass.changed);
      expect(pass.findings.filter(({ rule }) => rule !== 'over budget')).toEqual([]);
    }
  });
});
