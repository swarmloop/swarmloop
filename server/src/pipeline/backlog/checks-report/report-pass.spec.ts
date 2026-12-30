import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { CI_LAST_JOB_FILE, flakyLogFile } from '../../../core/files/brief-folders';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { task } from '../../../history/backlog/backlog.repository.spec-helpers';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import {
  MERGED_OUTCOME,
  seedCheck,
  seedDelivery,
  seedDoneRun,
  seedFlaky,
  seedJob,
  seedReturn,
  seedSample,
  seedVisit,
} from '../../../history/checks-figures/report-inputs.spec-helpers';
import { judge } from '../../../history/database/query-budget';
import { DocumentRepository } from '../../../history/documents/document.repository';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { attachmentsDir } from '../../../history/files/run-paths';
import { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import { reportOf } from '../../../testing/query-count.spec-helpers';
import { settleAll } from '../../../testing/settle-wait';
import { plannerFacts } from '../planner/planner-facts.spec-helpers';
import { ChecksReportBuilder } from './report-builder';
import { ChecksReportPass } from './report-pass';
import type { ChecksReport } from './report-figures';
import { TuningLogs } from './tuning-logs';

type Harness = Awaited<ReturnType<typeof plannerFacts>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A harness with a backlog that writes 'web' and only reads 'docs', and the pass over the real repositories. */
async function withPass(
  body: (h: Harness, pass: ChecksReportPass, backlogId: number) => Promise<void>,
  paused = false,
): Promise<void> {
  const h = await plannerFacts();
  try {
    const backlogs = h.app.get(BacklogRepository);
    const saved = await backlogs.saveBacklog({
      name: 'alpha',
      owner: 'ada',
      repositories: ['web', 'docs'],
      mergeMode: 'green',
      paused,
      createdAt: h.clock.iso(),
    });
    const inputs = h.app.get(ChecksReportInputs);
    const builder = new ChecksReportBuilder(inputs, h.app.get(ChecksReportRepository), h.clock);
    const pass = new ChecksReportPass(
      backlogs,
      inputs,
      h.app.get(ChecksReportRepository),
      h.app.get(ChecksBaselineRepository),
      builder,
      h.clock,
      h.app.get(DocumentRepository),
    );
    await body(h, pass, saved.id as number);
  } finally {
    await h.close();
  }
}

/** One finished run of `repository` for the first backlog that has it, that spent `minutes` in checks and CI together, an hour after the one before it. */
async function finish(
  h: Harness,
  index: number,
  minutes: number,
  repository = 'web',
  prefix = 'run',
  backlogId?: number,
) {
  const key = `${prefix}-${String(index).padStart(3, '0')}`;
  h.clock.advance(HOUR);
  const doneAt = h.clock.iso();
  const half = (minutes * MINUTE) / 2;
  const owner = (await h.app.get(BacklogRepository).listBacklogs()).find((backlog) =>
    backlog.repositories.includes(repository),
  );
  const run = await seedDoneRun(h.app, key, doneAt, { backlogId: backlogId ?? owner?.id, checksMs: half, ciMs: half });
  await seedCheck(h.app, run, `${key}-attempt`, { repo: repository });
  return run;
}

/** The statements the body sends to Postgres, each one as its text, once the work started before it has ended. */
async function statementsDuring(body: () => Promise<void>): Promise<string[]> {
  await settleAll();
  const real = Reflect.get<PostgresQueryRunner, 'query'>(PostgresQueryRunner.prototype, 'query');
  const statements: string[] = [];
  const spy = jest.spyOn(PostgresQueryRunner.prototype, 'query').mockImplementation(function (
    this: PostgresQueryRunner,
    ...args: Parameters<typeof real>
  ) {
    statements.push(args[0]);
    return real.apply(this, args);
  });
  try {
    await body();
  } finally {
    spy.mockRestore();
  }
  return statements;
}

async function runPass(h: Harness, pass: ChecksReportPass): Promise<void> {
  h.clock.advance(MINUTE);
  await pass.run(await h.app.get(BacklogRepository).listBacklogs());
}

/** Finishes `count` runs of `minutes` from `first` on, a pass after each. */
async function finishWithPass(h: Harness, pass: ChecksReportPass, first: number, count: number, minutes: number) {
  for (let index = first; index < first + count; index++) {
    await finish(h, index, minutes);
    await runPass(h, pass);
  }
}

async function reportEvents(h: Harness, backlogId: number) {
  return (await h.backlogs.events(backlogId, 100)).filter((event) => event.kind === 'checks-report');
}

/** The keys of the report events, the first sent first. */
const keysOf = async (h: Harness, backlogId: number) =>
  (await reportEvents(h, backlogId)).map((event) => event.eventKey).reverse();

/** The events the slower trigger sent. */
async function slowerEvents(h: Harness, backlogId: number) {
  return (await reportEvents(h, backlogId)).filter((event) => event.eventKey.includes(':slower:'));
}

/** How many runs are on the list of finished runs the pass has not looked at. */
async function pendingCount(h: Harness): Promise<number> {
  const [row] = await h.app
    .get(DataSource)
    .query<{ total: string }[]>('SELECT COUNT(*) AS total FROM checks_pending_runs');
  return Number(row?.total);
}

const baselineOf = (h: Harness, backlogId: number, repository = 'web') =>
  h.app.get(ChecksBaselineRepository).read(backlogId, repository);

describe('ChecksReportPass', () => {
  it('sends nothing below 5 finished runs and saves only the newest run key below 20', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      expect(await reportEvents(h, id)).toEqual([]);

      await finishWithPass(h, pass, 5, 15, 10);

      expect(await slowerEvents(h, id)).toEqual([]);
      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: null, slowerKey: null, lastRunKey: 'run-019' });
    }));

  it('saves the lowest median at 20 finished runs and sends the report once when checks and CI become twice as slow', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: 10 * MINUTE, lastRunKey: 'run-020', slowerKey: null });
      expect(await slowerEvents(h, id)).toEqual([]);

      // The median of the last 20 reaches 20 minutes, twice the lowest, with the tenth slow run.
      await finishWithPass(h, pass, 21, 12, 30);

      const events = await slowerEvents(h, id);
      const key = 'checks-report:web:slower:run-030';
      expect(events.map((event) => [event.eventKey, event.facts])).toEqual([[key, { repository: 'web', report: key }]]);
      expect(await h.app.get(ChecksReportRepository).byKey(id, key)).toMatchObject({ repository: 'web' });
      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: 10 * MINUTE, lastRunKey: 'run-032', slowerKey: key });
    }));

  it('sends nothing for a second pass on the same finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      await finishWithPass(h, pass, 21, 11, 30);
      const before = await reportEvents(h, id);
      const baseline = await baselineOf(h, id);

      await runPass(h, pass);

      expect(await reportEvents(h, id)).toEqual(before);
      expect(await baselineOf(h, id)).toEqual(baseline);
    }));

  it('starts over when a tuning task merges, and sends again when the figures double again', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      await finishWithPass(h, pass, 21, 11, 30);
      expect(await slowerEvents(h, id)).toHaveLength(1);

      await seedDoneRun(h.app, 'tune-run', h.clock.iso(), {
        backlogId: id,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });
      await finishWithPass(h, pass, 32, 1, 30);

      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: 30 * MINUTE, sinceTask: 'tune-web', slowerKey: null });

      await finishWithPass(h, pass, 33, 11, 70);

      const events = await slowerEvents(h, id);
      expect(events.map((event) => event.eventKey).sort()).toEqual([
        'checks-report:web:slower:run-030',
        'checks-report:web:slower:run-043',
      ]);
    }));

  it('sends nothing and keeps the slower figures of the baseline while a task that tunes the checks is open', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      const baseline = await baselineOf(h, id);
      const before = await reportEvents(h, id);
      await h.app
        .get(BacklogRepository)
        .saveTask({ ...task(id, 'tune', { fixesMain: null, tunesChecks: 'web', status: 'waiting', depends: [] }) });

      await finishWithPass(h, pass, 21, 12, 30);

      expect(await reportEvents(h, id)).toEqual(before);
      expect(await baselineOf(h, id)).toMatchObject({
        lowestMs: baseline?.lowestMs,
        slowerKey: baseline?.slowerKey,
        sinceTask: baseline?.sinceTask,
        lastRunKey: 'run-032',
      });
    }));

  it('gives a repository the backlog only reads no report and no baseline', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      await finishWithPass(h, pass, 21, 12, 30);

      expect(await baselineOf(h, id, 'docs')).toBeNull();
      expect((await reportEvents(h, id)).every((event) => event.facts.repository === 'web')).toBe(true);
    }));

  it('gives a repository the backlog only reads no report when another backlog writes it', () =>
    withPass(async (h, pass, id) => {
      const beta = await h.app.get(BacklogRepository).saveBacklog({
        name: 'beta',
        owner: 'ada',
        repositories: ['docs'],
        mergeMode: 'green',
        paused: false,
        createdAt: h.clock.iso(),
      });
      for (let index = 1; index <= 6; index++) {
        const own = await finish(h, index, 10);
        await seedCheck(h.app, own, `${own.key}-docs`, { repo: 'docs', commandIndex: 1 });
        await seedDelivery(h.app, own, ['web published org/web', 'docs read']);
        const other = await finish(h, index, 10, 'docs', 'docs', beta.id);
        await seedDelivery(h.app, other, ['docs published org/docs']);
        await runPass(h, pass);
      }

      expect(await baselineOf(h, id, 'docs')).toBeNull();
      expect((await reportEvents(h, id)).map((event) => event.facts.repository)).toEqual(['web']);
      expect((await reportEvents(h, beta.id as number)).map((event) => event.facts.repository)).toEqual(['docs']);
    }));

  it('gives a backlog that is paused nothing', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);

      expect(await baselineOf(h, id)).toBeNull();
      expect(await reportEvents(h, id)).toEqual([]);
    }, true));
});

describe('the count triggers on stored runs', () => {
  it('sends nothing at 4 finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);

      expect(await reportEvents(h, id)).toEqual([]);
    }));

  it('sends one report at each of 5, 10, 15 and 20 finished runs, and no milestone report', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);

      expect(await keysOf(h, id)).toEqual([
        'checks-report:web:runs:run-005',
        'checks-report:web:runs:run-010',
        'checks-report:web:runs:run-015',
        'checks-report:web:runs:run-020',
      ]);
      expect((await reportEvents(h, id)).every((event) => event.facts.repository === 'web')).toBe(true);
    }));

  it('gives the report at 6 when two runs finish between two passes, and the next one 5 runs after it', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      await finish(h, 5, 10);
      await finish(h, 6, 10);
      await runPass(h, pass);
      expect(await keysOf(h, id)).toEqual(['checks-report:web:runs:run-006']);

      await finishWithPass(h, pass, 7, 5, 10);

      expect(await keysOf(h, id)).toEqual(['checks-report:web:runs:run-006', 'checks-report:web:runs:run-011']);
    }));

  it('sends one report when 20 runs have finished since the last one, past 20 finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 39, 10);
      expect(await keysOf(h, id)).toEqual([
        'checks-report:web:runs:run-005',
        'checks-report:web:runs:run-010',
        'checks-report:web:runs:run-015',
        'checks-report:web:runs:run-020',
      ]);

      await finishWithPass(h, pass, 40, 1, 10);

      expect((await keysOf(h, id)).slice(4)).toEqual(['checks-report:web:runs:run-040']);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, 'checks-report:web:runs:run-040');
      expect(JSON.parse(stored?.report ?? '{}')).toMatchObject({ runs: 20 });
    }));

  it('sends a report 5 new runs after the last one once a day has passed, past 20 finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      const before = await keysOf(h, id);
      for (let index = 21; index <= 24; index++) {
        h.clock.advance(23 * HOUR);
        await finish(h, index, 10);
        await runPass(h, pass);
      }
      expect(await keysOf(h, id)).toEqual(before);

      h.clock.advance(23 * HOUR);
      await finish(h, 25, 10);
      await runPass(h, pass);

      expect(await keysOf(h, id)).toEqual([...before, 'checks-report:web:runs:run-025']);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, 'checks-report:web:runs:run-025');
      expect(JSON.parse(stored?.report ?? '{}')).toMatchObject({ runs: 5 });
    }));

  it('shows the median of the new runs in a day report, and the report before keeps the old median', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      h.clock.advance(24 * HOUR);
      await finishWithPass(h, pass, 21, 5, 15);

      const stored = await h.app.get(ChecksReportRepository).byKey(id, 'checks-report:web:runs:run-025');
      const report = JSON.parse(stored?.report ?? '{}') as ChecksReport;
      expect(report).toMatchObject({
        runs: 5,
        checksMedianMs: 7.5 * MINUTE,
        previous: { checksMedianMs: 5 * MINUTE },
      });
    }));

  it('holds no run that finished before a merged tuning task in the first report after it', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 25, 10);
      await seedDoneRun(h.app, 'tune-run', h.clock.iso(), {
        backlogId: id,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });
      h.clock.advance(24 * HOUR);
      await finishWithPass(h, pass, 26, 5, 10);

      const stored = await h.app.get(ChecksReportRepository).byKey(id, 'checks-report:web:runs:run-030');
      expect(JSON.parse(stored?.report ?? '{}')).toMatchObject({ runs: 5, tuningBetween: 'tune-web' });
    }));

  it('counts again from the merge of a tuning task, and the report 20 runs after it holds the one before and the task', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 25, 10);
      await seedDoneRun(h.app, 'tune-run', h.clock.iso(), {
        backlogId: id,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });

      await finishWithPass(h, pass, 26, 19, 10);
      expect((await keysOf(h, id)).slice(4)).toEqual([]);

      await finishWithPass(h, pass, 45, 1, 10);

      const key = 'checks-report:web:runs:run-045';
      expect((await keysOf(h, id)).slice(4)).toEqual([key]);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, key);
      const report = JSON.parse(stored?.report ?? '{}') as ChecksReport;
      expect(report).toMatchObject({ runs: 20, tuningBetween: 'tune-web', previous: { runs: 5 } });
    }));

  it('sends the report due at a run whose done_at is older than the runs already handled, as the merge watch stamps it', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      const stamped = new Date(Date.parse(h.clock.iso()) - 5 * HOUR).toISOString();
      h.clock.advance(HOUR);
      const run = await seedDoneRun(h.app, 'run-005', stamped, { backlogId: id, updatedAt: h.clock.iso() });
      await seedCheck(h.app, run, 'run-005-attempt', {});

      await runPass(h, pass);

      expect(await keysOf(h, id)).toEqual(['checks-report:web:runs:run-004']);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, 'checks-report:web:runs:run-004');
      expect(JSON.parse(stored?.report ?? '{}')).toMatchObject({ runs: 5 });
    }));

  it('sends the report due at a new run when an older run it took in is written again first, and empties the list', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      await finish(h, 5, 10);
      h.clock.advance(MINUTE);
      await h.app.get(DataSource).query(`UPDATE runs SET updated_at = $1 WHERE key = 'run-001'`, [h.clock.iso()]);
      await seedDoneRun(h.app, 'no-pair', h.clock.iso(), { backlogId: id });
      expect(await pendingCount(h)).toBe(2);

      await runPass(h, pass);

      expect(await keysOf(h, id)).toEqual(['checks-report:web:runs:run-005']);
      expect(await pendingCount(h)).toBe(0);
    }));

  it('records the event of a stored report whose event was lost, once', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      await finish(h, 5, 10);
      const key = 'checks-report:web:runs:run-005';
      const builder = new ChecksReportBuilder(
        h.app.get(ChecksReportInputs),
        h.app.get(ChecksReportRepository),
        h.clock,
      );
      const runs = (await h.app.get(ChecksReportInputs).finishedRuns(id, 'web')).slice(0, 20);
      await builder.build(id, 'web', key, { runs, before: null, tuningBetween: null, flakySince: null });
      expect(await reportEvents(h, id)).toEqual([]);

      await runPass(h, pass);

      expect(await keysOf(h, id)).toEqual([key]);
      await runPass(h, pass);
      expect(await keysOf(h, id)).toEqual([key]);
    }));

  it('sends only the slower report when the every-20 count is also due, and counts 20 runs from it', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 30, 10);
      // The median of the last 20 reaches twice the lowest at run 40, where 20 runs have also finished since run 20.
      await finishWithPass(h, pass, 31, 10, 30);

      expect((await keysOf(h, id)).slice(4)).toEqual(['checks-report:web:slower:run-040']);

      await finishWithPass(h, pass, 41, 20, 30);

      expect((await keysOf(h, id)).slice(4)).toEqual([
        'checks-report:web:slower:run-040',
        'checks-report:web:runs:run-060',
      ]);
    }));

  it('sends nothing for a second pass on the same finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 7, 10);
      const before = await reportEvents(h, id);

      await runPass(h, pass);

      expect(await reportEvents(h, id)).toEqual(before);
    }));
});

describe('the pairs the pass looks at', () => {
  it.each([
    [2, 6],
    [8, 6],
    [2, 100],
  ])(
    'sends one query and records no event for a pass with no new run, for %i backlogs and %i stored runs',
    (count, stored) =>
      withPass(async (h, pass, id) => {
        const backlogs = h.app.get(BacklogRepository);
        for (let index = 1; index < count; index++) {
          await backlogs.saveBacklog({
            name: `backlog-${index}`,
            owner: 'ada',
            repositories: ['web', 'docs'],
            mergeMode: 'green',
            paused: false,
            createdAt: h.clock.iso(),
          });
        }
        for (let index = 1; index <= stored; index++) await finish(h, index, 10);
        await runPass(h, pass);
        const events = await reportEvents(h, id);
        const listed = await backlogs.listBacklogs();

        const statements = await statementsDuring(() => pass.run(listed));

        expect(statements).toHaveLength(1);
        expect(await reportEvents(h, id)).toEqual(events);
      }),
  );

  it('sends the same number of queries for a pair looked at after a merge, whatever the number of held runs', async () => {
    const counts: number[] = [];
    for (const held of [24, 44]) {
      await withPass(async (h, pass, id) => {
        await finishWithPass(h, pass, 1, held, 10);
        await seedDoneRun(h.app, 'tune-run', h.clock.iso(), {
          backlogId: id,
          taskId: 'tune-web',
          tunesChecks: 'web',
          mergeOutcome: MERGED_OUTCOME,
        });
        await finish(h, held + 1, 10);
        h.clock.advance(MINUTE);
        const listed = await h.app.get(BacklogRepository).listBacklogs();
        counts.push((await statementsDuring(() => pass.run(listed))).length);
      });
    }
    expect(counts[0]).toBe(counts[1]);
  });

  it('sends the same number of queries for a pair looked at, whatever the number of finished runs that do not publish it', async () => {
    const counts: number[] = [];
    for (const reading of [3, 45]) {
      await withPass(async (h, pass) => {
        for (let index = 1; index <= reading; index++) {
          await seedDelivery(h.app, await finish(h, index, 10), ['web read']);
        }
        await runPass(h, pass);
        await finish(h, reading + 1, 10);
        h.clock.advance(MINUTE);
        const listed = await h.app.get(BacklogRepository).listBacklogs();
        counts.push((await statementsDuring(() => pass.run(listed))).length);
      });
    }
    expect(counts[0]).toBeGreaterThan(1);
    expect(counts[1]).toBe(counts[0]);
  });

  it('notes the repository it looks at and the report it sends on the operation it runs in', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      await finish(h, 5, 10);

      const { report } = await reportOf({ kind: 'pass', name: 'backlog pass' }, () => runPass(h, pass));

      expect(report.looked).toEqual([`${id} web`]);
      expect(report.reported).toEqual(['checks-report:web:runs:run-005']);
    }));

  it('reads the delivery list of a pair whose only finished run is the pending one once', () =>
    withPass(async (h, pass) => {
      await finish(h, 1, 10);

      const { report } = await reportOf({ kind: 'pass', name: 'backlog pass' }, () => runPass(h, pass));

      expect(report.looked).toHaveLength(1);
      expect(judge(report)).toEqual([]);
    }));

  it('holds the newest runs that publish, newest first, when some of the newest finished runs do not', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      for (let index = 5; index <= 7; index++) await seedDelivery(h.app, await finish(h, index, 10), ['web read']);
      await runPass(h, pass);
      expect(await reportEvents(h, id)).toEqual([]);

      await finishWithPass(h, pass, 8, 1, 10);

      const key = 'checks-report:web:runs:run-008';
      expect(await keysOf(h, id)).toEqual([key]);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, key);
      expect(JSON.parse(stored?.report ?? '{}') as ChecksReport).toMatchObject({ runs: 5 });
    }));

  it('looks no further back than the newest 100 finished runs, so fewer than 5 publishing among them send no report', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      for (let index = 5; index < 105; index++) await seedDelivery(h.app, await finish(h, index, 10), ['web read']);
      await runPass(h, pass);

      await finishWithPass(h, pass, 105, 1, 10);

      expect(await reportEvents(h, id)).toEqual([]);
      expect(await baselineOf(h, id)).toMatchObject({ lastRunKey: 'run-105' });
    }));

  it('looks only at the repository with a newly finished run', () =>
    withPass(async (h, pass, id) => {
      const beta = await h.app.get(BacklogRepository).saveBacklog({
        name: 'beta',
        owner: 'ada',
        repositories: ['api'],
        mergeMode: 'green',
        paused: false,
        createdAt: h.clock.iso(),
      });
      await finishWithPass(h, pass, 1, 4, 10);
      for (let index = 1; index <= 3; index++) {
        await finish(h, index, 10, 'api', 'api');
        await runPass(h, pass);
      }
      const apiBaseline = await baselineOf(h, beta.id as number, 'api');
      expect(apiBaseline).toMatchObject({ lastRunKey: 'api-003' });

      await finishWithPass(h, pass, 5, 1, 10);

      expect(await baselineOf(h, id)).toMatchObject({ lastRunKey: 'run-005' });
      expect(await keysOf(h, id)).toEqual(['checks-report:web:runs:run-005']);
      expect(await baselineOf(h, beta.id as number, 'api')).toEqual(apiBaseline);
      expect(await reportEvents(h, beta.id as number)).toEqual([]);
    }));

  it('sends the report due at 20 when runs 20 and 21 finish between two passes, and the next 20 runs after it', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 19, 10);
      expect((await keysOf(h, id)).slice(3)).toEqual([]);
      await finish(h, 20, 10);
      await finish(h, 21, 10);
      await runPass(h, pass);
      expect((await keysOf(h, id)).slice(3)).toEqual(['checks-report:web:runs:run-021']);

      await finishWithPass(h, pass, 22, 20, 10);

      expect((await keysOf(h, id)).slice(3)).toEqual([
        'checks-report:web:runs:run-021',
        'checks-report:web:runs:run-041',
      ]);
    }));

  it('records the event of a report whose event write failed on the next pass with no new run', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 4, 10);
      await finish(h, 5, 10);
      const key = 'checks-report:web:runs:run-005';
      const record = jest
        .spyOn(h.app.get(BacklogRepository), 'recordEvent')
        .mockRejectedValueOnce(new Error('the database is down'));

      await expect(runPass(h, pass)).rejects.toThrow('the database is down');
      record.mockRestore();
      expect(await baselineOf(h, id)).toMatchObject({ lastRunKey: 'run-004' });
      expect(await keysOf(h, id)).toEqual([]);
      expect(await pendingCount(h)).toBeGreaterThan(0);

      await runPass(h, pass);

      expect(await keysOf(h, id)).toEqual([key]);
      expect(await baselineOf(h, id)).toMatchObject({ lastRunKey: 'run-005' });
      expect(await pendingCount(h)).toBe(0);
    }));
});

describe('a slower report on stored runs', () => {
  it('reaches the planner with the renderer cores, the CI job minutes and the flaky tests since the last tuning start, and the tuning run reads its last job and their failed logs', () =>
    withPass(async (h, pass, id) => {
      const beforeTuning = h.clock.iso();
      h.clock.advance(HOUR);
      const tuningStart = h.clock.iso();
      await seedFlaky(h.app, 'earlier-run', 'web', 'old-e2e', {
        createdAt: beforeTuning,
        failedLog: 'the old failure',
      });
      h.clock.advance(HOUR);
      // A flaky test recorded while the tuning task is open: no finished run of the report holds it.
      await seedFlaky(h.app, 'recorded-run', 'web', 'e2e', {
        createdAt: h.clock.iso(),
        failedLog: 'the failed log of e2e, Bearer abc123secret',
      });
      h.clock.advance(HOUR);
      await seedDoneRun(h.app, 'tune-run', h.clock.iso(), {
        backlogId: id,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
        createdAt: tuningStart,
      });
      for (let index = 1; index <= 31; index++) {
        const minutes = index <= 20 ? 10 : 30;
        const run = await finish(h, index, minutes);
        await seedCheck(h.app, run, `${run.key}-browser`, { name: 'browser', commandIndex: 1, browserCores: 2 });
        await seedVisit(h.app, run, 'checks', 600_000, `${run.key}-browser`, [
          seedSample('0', 100),
          seedSample('renderer:1', 200),
        ]);
        await seedJob(h.app, run, { project: 'org/web', jobId: index });
        await seedReturn(h.app, run, 'checks', { commands: ['npm test'] });
        await runPass(h, pass);
      }
      const [event] = await slowerEvents(h, id);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, event.eventKey);
      const report = JSON.parse(stored?.report ?? '{}') as ChecksReport;

      expect(report.runs).toBe(20);
      expect(report.checks).toContainEqual(
        expect.objectContaining({ name: 'browser', browserCoresHeld: 2, browserCoresUsed: 2 }),
      );
      expect(report.jobs).toContainEqual(
        expect.objectContaining({ name: 'test', setUpMs: 120_000, ownMs: 480_000, waitMs: 60_000 * 20 }),
      );

      const given = await h.eventFacts().of('ada', event, 'turn-1');

      expect(report.flaky).toEqual([{ test: 'e2e', count: 1, runs: ['recorded-run'], newestId: expect.any(Number) }]);
      expect(given.head).toContain('The job that ends last, and so sets how long CI takes: test');
      expect(given.file).toBe('/work/brief/attachments/web-checks-report.md');
      const reportFile = readFileSync(join(attachmentsDir(h.config, 'turn-1'), 'web-checks-report.md'), 'utf8');
      expect(reportFile).toContain('browser');
      expect(reportFile).toContain('e2e: recorded once, in the runs recorded-run');
      expect(reportFile).not.toContain('old-e2e');

      h.redMain('web', 'the whole log of the last job');
      // A flaky test recorded after the report, while the tuning task still waits: its log is written too.
      const late = await seedFlaky(h.app, 'late-run', 'web', 'unit', {
        createdAt: h.clock.iso(),
        failedLog: 'late unit',
      });
      const logs = new TuningLogs(
        h.app.get(ChecksReportRepository),
        h.app.get(FlakyTestRepository),
        h.host,
        h.app.get(AttachmentStore),
        h.config,
        h.clock,
        h.app.get(ChecksReportInputs),
      );
      h.clock.advance(MINUTE);
      await logs.write('tune-1', id, 'web', 'ada');

      expect(readFileSync(join(attachmentsDir(h.config, 'tune-1'), CI_LAST_JOB_FILE), 'utf8')).toBe(
        'the whole log of the last job',
      );
      const newestId = report.flaky?.[0]?.newestId ?? 0;
      expect(readFileSync(join(attachmentsDir(h.config, 'tune-1'), flakyLogFile('e2e', newestId)), 'utf8')).toBe(
        'the failed log of e2e, Bearer ***',
      );
      expect(readFileSync(join(attachmentsDir(h.config, 'tune-1'), flakyLogFile('unit', late.id)), 'utf8')).toBe(
        'late unit',
      );
    }));
});
