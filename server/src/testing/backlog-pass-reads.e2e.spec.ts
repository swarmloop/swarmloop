import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { inOperation, onOperationEnd } from '../core/runtime/operation';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { seedCheck, seedDelivery, seedDoneRun } from '../history/checks-figures/report-inputs.spec-helpers';
import { judge, type BudgetFinding } from '../history/database/query-budget';
import { BacklogScheduler } from '../pipeline/backlog/scheduling/scheduler';
import { countQueries, reportOf } from './query-count.spec-helpers';
import { RepositoryHost } from '../steps/shared/git-work/repository-host';
import { MAIN_HEAD, insertTask, storeWakeRebase, storedQuietly, type StoredKind } from './stored-tasks.spec-helpers';
import { createTestApp, type TestApp } from './test-app';

const AT = '2026-11-30T10:00:00Z';
const BACKLOGS = ['shop', 'blog', 'docs'];
const HOUR = 60 * 60 * 1000;

/**
 * Every kind of open task whose run the pass reads documents or commands of: an epic that asks and is routed to its
 * agent, a run that waits at research on a question the planner holds, and a run held on the main wait that a green
 * main wakes. The planned, working, epic and merge-wait tasks fill a backlog as they do in a real one.
 */
const OPEN_KINDS: StoredKind[] = ['planned', 'open', 'merge-wait', 'main-wait', 'epic', 'epic-asking', 'question-wait'];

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
  async function countedPass(): Promise<{ statements: number; findings: BudgetFinding[] }> {
    const scheduler = app.app.get(BacklogScheduler);
    await scheduler.tick();
    await scheduler.tick();
    await app.settled();
    const counted = await countQueries(app.app, async () => {
      await inOperation({ kind: 'pass', name: 'backlog pass' }, () => scheduler.tick());
      await app.settled();
    });
    return { statements: counted.statements, findings: counted.findings.flatMap(({ findings }) => findings) };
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
    // The pass stays inside the budget file's number for it, with no query sent twice or for each item of a list: the
    // count follows what changed, not what is stored.
    for (const pass of [few, many]) {
      expect(pass.findings).toEqual([]);
    }
  });
});

/** The same main as a real one reads: green at one head. */
function mockGreenMain(app: TestApp): void {
  jest.spyOn(app.app.get(RepositoryHost), 'main').mockResolvedValue({
    repository: 'demo',
    branch: 'main',
    state: 'green',
    head: MAIN_HEAD,
    failingJobs: [],
    durationMs: null,
    url: null,
  });
}

describe('one backlog pass that looks at a repository or sends a checks report', () => {
  let app: TestApp;
  let backlogId = 0;
  let stored = 0;
  let mergedTask = 0;

  /** An app with one open backlog, its active milestone and a merged task of an accepted one, and nothing else. */
  async function boot(): Promise<void> {
    app = await createTestApp({ env: { BACKLOG_PARALLEL: '1' } });
    mockGreenMain(app);
    const repository = app.app.get(BacklogRepository);
    const backlog = await repository.saveBacklog({
      name: 'shop',
      owner: 'test-admin',
      repositories: ['demo'],
      mergeMode: 'ok',
      paused: false,
      createdAt: AT,
    });
    backlogId = backlog.id as number;
    await repository.saveMilestone({
      backlogId,
      number: 1,
      title: 'Milestone 1',
      goal: 'Ship it.',
      status: 'active',
      createdAt: AT,
    });
    const accepted = await repository.saveMilestone({
      backlogId,
      number: 2,
      title: 'Milestone 2',
      goal: 'Ship it earlier.',
      status: 'accepted',
      createdAt: AT,
    });
    const [task] = await app.app.get(DataSource).query<{ id: number }[]>(
      `INSERT INTO runs (key, status, state, done_at, current_step, runtime, code_host, created_at, updated_at, backlog_id, milestone_id, task_status)
           VALUES ('merged-task', 'done', 'done', $1::text, 'done', 'claude', '', $1::text, $1::text, $2::int, $3::int, 'merged') RETURNING id`,
      [AT, backlogId, accepted.id],
    );
    mergedTask = task.id;
    stored = 0;
  }

  beforeEach(boot);

  afterEach(async () => {
    await app.close();
  });

  /** One finished run of the backlog with checks of 'demo', that publishes it or only reads it. Gives its key. */
  async function finished(publishes: boolean): Promise<string> {
    stored += 1;
    app.clock.advance(HOUR);
    const key = `done-${stored}`;
    const run = await seedDoneRun(app.app, key, app.clock.iso(), { backlogId });
    await seedCheck(app.app, run, `${key}-attempt`, { repo: 'demo' });
    await seedDelivery(app.app, run, [publishes ? 'demo published' : 'demo read']);
    return key;
  }

  /**
   * `count` finished parts of a merged task of an accepted milestone, with checks of 'demo' and a delivery list that
   * only reads it, stored at once: the finished runs of the backlog that do not publish the repository.
   */
  async function finishedReading(count: number): Promise<void> {
    const data = app.app.get(DataSource);
    stored += 1;
    app.clock.advance(HOUR);
    const at = app.clock.iso();
    const prefix = `reading-${stored}-`;
    await data.query(
      `INSERT INTO runs (key, status, state, done_at, current_step, runtime, code_host, created_at, updated_at, parent_run_id)
         SELECT $1::text || n, 'done', 'done', $2::text, 'pipeline', 'claude', '', $2::text, $2::text, $3::int
         FROM generate_series(1, $4::int) n`,
      [prefix, at, mergedTask, count],
    );
    await data.query(
      `INSERT INTO check_commands (run_id, attempt_id, repo, command, name, command_index, status, skipped, exit_code, cores, browser_cores)
         SELECT id, key, 'demo', 'npm test', 'test', 0, 'passed', 0, 0, 4, 0 FROM runs WHERE key LIKE $1`,
      [`${prefix}%`],
    );
    await data.query(
      `INSERT INTO documents (run_id, step_stat_id, kind, attempt, body, path, created_at)
         SELECT id, 0, 'delivery', 0, E'demo read\n', '', $2::text FROM runs WHERE key LIKE $1`,
      [`${prefix}%`, at],
    );
    await data.query(
      `INSERT INTO checks_pending_runs (run_id, created_at) SELECT id, $2::text FROM runs WHERE key LIKE $1`,
      [`${prefix}%`, at],
    );
  }

  /**
   * Two passes take the stored runs off the list of finished runs the pass has not looked at. Then one more finished run
   * that publishes 'demo' comes, and one scheduler pass is counted as the operation the server runs it in, with the
   * operations it wakes.
   */
  async function countedLook() {
    const scheduler = app.app.get(BacklogScheduler);
    await scheduler.tick();
    await scheduler.tick();
    await app.settled();
    const pending = await finished(true);
    const ended: string[] = [];
    const stop = onOperationEnd((operation) => ended.push(operation.name));
    try {
      const counted = await countQueries(app.app, async () => {
        const { report } = await reportOf({ kind: 'pass', name: 'backlog pass' }, () => scheduler.tick());
        await app.settled();
        return report;
      });
      return { pending, ended, ...counted };
    } finally {
      stop();
    }
  }

  it('sends the same statements for a look at 3, 30, 100 and 3,000 finished runs that do not publish the repository, and reads no more rows for 3,000 than for 100', async () => {
    const lookedAt = new Map<number, { statements: number; rows: number; findings: unknown[] }>();
    for (const reading of [3, 30, 100, 3000]) {
      // Each size on an app of its own, so the one run that publishes is the same on all.
      if (lookedAt.size > 0) {
        await app.close();
        await boot();
      }
      await finishedReading(reading);
      const look = await countedLook();
      expect(look.result.looked).toEqual([`${backlogId} demo`]);
      expect(look.result.reported).toEqual([]);
      lookedAt.set(reading, { statements: look.statements, rows: look.rows, findings: look.findings });
    }
    const looks = [...lookedAt.values()];
    expect(new Set(looks.map((look) => look.statements)).size).toBe(1);
    expect(lookedAt.get(3000)?.rows).toBe(lookedAt.get(100)?.rows);
    expect(looks.map((look) => look.findings)).toEqual([[], [], [], []]);
  });

  it('judges a pass that sends a checks report with the allowance of a look and of a report', async () => {
    for (let at = 0; at < 4; at += 1) await finished(true);

    const look = await countedLook();

    expect(look.result.looked).toEqual([`${backlogId} demo`]);
    expect(look.result.reported).toEqual([`checks-report:demo:runs:${look.pending}`]);
    expect(judge(look.result)).toEqual([]);
    // The planner turn the event woke is an operation of its own, judged apart: what it sends is not the pass's.
    expect(look.ended).toContain('planner turn');
  });
});
