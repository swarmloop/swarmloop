import { readFileSync } from 'fs';
import { join } from 'path';
import { CI_LAST_JOB_FILE } from '../../../core/files/brief-folders';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { task } from '../../../history/backlog/backlog.repository.spec-helpers';
import { ChecksBaselineRepository } from '../../../history/checks-figures/checks-baseline.repository';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import {
  MERGED_OUTCOME,
  seedCheck,
  seedDoneRun,
  seedJob,
  seedReturn,
  seedSample,
  seedVisit,
} from '../../../history/checks-figures/report-inputs.spec-helpers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { attachmentsDir } from '../../../history/files/run-paths';
import { plannerFacts } from '../planner/planner-facts.spec-helpers';
import { ChecksReportBuilder } from './report-builder';
import { ChecksReportPass } from './report-pass';
import type { ChecksReport } from './report-figures';
import { TuningLogs } from './tuning-logs';

type Harness = Awaited<ReturnType<typeof plannerFacts>>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 1);

/** A harness with a backlog that writes 'web' and only reads 'docs', and the pass over the real repositories. */
async function withPass(
  body: (h: Harness, pass: ChecksReportPass, backlogId: number) => Promise<void>,
  paused = false,
): Promise<void> {
  const h = await plannerFacts();
  try {
    // The clock stands after every run the specs seed, as the server's does.
    h.clock.advance(400 * 24 * HOUR);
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
    const pass = new ChecksReportPass(backlogs, inputs, h.app.get(ChecksBaselineRepository), builder, h.clock);
    await body(h, pass, saved.id as number);
  } finally {
    await h.close();
  }
}

/** One finished run of 'web' that spent `minutes` in checks and CI together. */
async function finish(h: Harness, index: number, minutes: number) {
  const key = `run-${String(index).padStart(3, '0')}`;
  const doneAt = new Date(START + index * HOUR).toISOString();
  const half = (minutes * MINUTE) / 2;
  const run = await seedDoneRun(h.app, key, doneAt, { checksMs: half, ciMs: half });
  await seedCheck(h.app, run, `${key}-attempt`, {});
  return run;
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

const baselineOf = (h: Harness, backlogId: number, repository = 'web') =>
  h.app.get(ChecksBaselineRepository).read(backlogId, repository);

describe('ChecksReportPass', () => {
  it('sends nothing and saves no baseline below 20 finished runs', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 19, 10);

      expect(await reportEvents(h, id)).toEqual([]);
      expect(await baselineOf(h, id)).toBeNull();
    }));

  it('saves the lowest median at 20 finished runs and sends the report once when checks and CI become twice as slow', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: 10 * MINUTE, lastRunKey: 'run-020', slowerKey: null });
      expect(await reportEvents(h, id)).toEqual([]);

      // The median of the last 20 reaches 20 minutes, twice the lowest, with the tenth slow run.
      await finishWithPass(h, pass, 21, 12, 30);

      const events = await reportEvents(h, id);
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
      expect(await reportEvents(h, id)).toHaveLength(1);

      await seedDoneRun(h.app, 'tune-run', new Date(START + 31.5 * HOUR).toISOString(), {
        backlogId: id,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
      });
      await finishWithPass(h, pass, 32, 1, 30);

      expect(await baselineOf(h, id)).toMatchObject({ lowestMs: 30 * MINUTE, sinceTask: 'tune-web', slowerKey: null });

      await finishWithPass(h, pass, 33, 11, 70);

      const events = await reportEvents(h, id);
      expect(events.map((event) => event.eventKey).sort()).toEqual([
        'checks-report:web:slower:run-030',
        'checks-report:web:slower:run-043',
      ]);
    }));

  it('sends nothing and keeps the baseline while a task that tunes the checks is open', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      const baseline = await baselineOf(h, id);
      await h.app
        .get(BacklogRepository)
        .saveTask({ ...task(id, 'tune', { fixesMain: null, tunesChecks: 'web', status: 'waiting', depends: [] }) });

      await finishWithPass(h, pass, 21, 12, 30);

      expect(await reportEvents(h, id)).toEqual([]);
      expect(await baselineOf(h, id)).toEqual(baseline);
    }));

  it('gives a repository the backlog only reads no report and no baseline', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);
      await finishWithPass(h, pass, 21, 12, 30);

      expect(await baselineOf(h, id, 'docs')).toBeNull();
      expect((await reportEvents(h, id)).every((event) => event.facts.repository === 'web')).toBe(true);
    }));

  it('gives a backlog that is paused nothing', () =>
    withPass(async (h, pass, id) => {
      await finishWithPass(h, pass, 1, 20, 10);

      expect(await baselineOf(h, id)).toBeNull();
      expect(await reportEvents(h, id)).toEqual([]);
    }, true));
});

describe('a slower report on stored runs', () => {
  it('reaches the planner with the renderer cores and the CI job minutes, and the tuning run reads its last job', () =>
    withPass(async (h, pass, id) => {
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
      const [event] = await reportEvents(h, id);
      const stored = await h.app.get(ChecksReportRepository).byKey(id, event.eventKey);
      const report = JSON.parse(stored?.report ?? '{}') as ChecksReport;

      expect(report.checks).toContainEqual(
        expect.objectContaining({ name: 'browser', browserCoresHeld: 2, browserCoresUsed: 2 }),
      );
      expect(report.jobs).toContainEqual(
        expect.objectContaining({ name: 'test', setUpMs: 120_000, ownMs: 480_000, waitMs: 60_000 * 20 }),
      );

      const given = await h.eventFacts().of('ada', event, 'turn-1');

      expect(given.head).toContain('The job that ends last, and so sets how long CI takes: test');
      expect(given.file).toBe('/work/brief/attachments/web-checks-report.md');
      expect(readFileSync(join(attachmentsDir(h.config, 'turn-1'), 'web-checks-report.md'), 'utf8')).toContain(
        'browser',
      );

      h.redMain('web', 'the whole log of the last job');
      const logs = new TuningLogs(
        h.app.get(ChecksReportRepository),
        h.host,
        h.app.get(AttachmentStore),
        h.config,
        h.clock,
      );
      h.clock.advance(MINUTE);
      await logs.write('tune-1', id, 'web', 'ada');

      expect(readFileSync(join(attachmentsDir(h.config, 'tune-1'), CI_LAST_JOB_FILE), 'utf8')).toBe(
        'the whole log of the last job',
      );
    }));
});
