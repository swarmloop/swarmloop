import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { Logger } from '@nestjs/common';
import { CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE, flakyLogFile } from '../../../core/files/brief-folders';
import { checkOutputPath } from '../../../core/output/check-output';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { ChecksReportInputs } from '../../../history/checks-figures/report-inputs';
import { MERGED_OUTCOME, seedDoneRun, seedFlaky } from '../../../history/checks-figures/report-inputs.spec-helpers';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { FlakyTestRepository } from '../../../history/stats/flaky-test.repository';
import { attachmentsDir, root } from '../../../history/files/run-paths';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { reportOf } from '../../../testing/query-count.spec-helpers';
import type { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { MainReruns } from '../../../steps/shared/ci-outage/main-reruns';
import { RepositoryHost } from '../../../steps/shared/git-work/repository-host';
import type { RepositoryOrigins } from '../../../steps/shared/git-work/repository-origins';
import type { RunNames } from '../../../steps/shared/reports/run-names';
import { FakeBacklogHost } from '../../../testing/fakes/fake-backlog-host';
import type { ChecksReport } from './report-figures';
import { TuningLogs } from './tuning-logs';

const REPORT: ChecksReport = {
  repository: 'web',
  runs: 20,
  checksMedianMs: 1,
  ciMedianMs: 1,
  checks: [],
  jobs: [],
  lastJob: { name: 'test', runKey: 'run-7', project: 'acme/web', jobId: 42 },
  costliestCheck: { name: 'browser', runKey: 'run-7', attemptId: 'att-1', commandIndex: 2 },
  previous: null,
  tuningBetween: null,
  flaky: [],
};

const HOUR = 60 * 60_000;
const JOB_LOG = Array.from({ length: 500 }, (_, index) => `job line ${index}`).join('\n');
const CHECK_OUTPUT = Array.from({ length: 500 }, (_, index) => `check line ${index}`).join('\n');

async function setup(report: ChecksReport | null = REPORT) {
  const db = await repositoryDatabase();
  const fake = new FakeBacklogHost();
  fake.addProject('acme/web', 'main', 'web-head');
  fake.setTrace(JOB_LOG);
  const registry = {
    forRun: async () => registry,
    forOrigin: (origin: string) => (fake.matchesOrigin(origin) ? fake.name : null),
    byName: () => fake,
  } as unknown as CodeHostRegistry;
  const origins = {
    of: async () => ({ origin: FakeBacklogHost.originOf('acme/web'), project: 'acme/web' }),
  } as unknown as RepositoryOrigins;
  const names = { taskTitle: async () => null } as unknown as RunNames;
  const host = new RepositoryHost(origins, registry, names, new MainReruns(db.clock));
  const reports = db.app.get(ChecksReportRepository);
  if (report) {
    await reports.store({
      backlogId: 1,
      repository: 'web',
      eventKey: 'checks-report:web:slower:run-7',
      report: JSON.stringify(report),
      createdAt: db.clock.iso(),
    });
    db.clock.advance(1000);
  }
  const store = new AttachmentStore(db.config, db.clock);
  const logs = new TuningLogs(
    reports,
    db.app.get(FlakyTestRepository),
    host,
    store,
    db.config,
    db.clock,
    db.app.get(ChecksReportInputs),
  );
  const writeOutput = (text: string) => {
    const path = checkOutputPath(root(db.config), 'run-7', 'checks', 'att-1', 2);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const fileOf = (name: string) => join(attachmentsDir(db.config, 'tune-1'), name);
  return { ...db, fake, logs, store, writeOutput, fileOf };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function withSetup(body: (h: Setup) => Promise<void>, report: ChecksReport | null = REPORT): Promise<void> {
  const h = await setup(report);
  try {
    await body(h);
  } finally {
    await h.close();
  }
}

const FLAKY_DRAFT = {
  project: 'acme/web',
  repository: 'web',
  ref: 'main',
  seed: '',
  passedLog: 'green',
  createdAt: '2026-12-20T10:00:00.000Z',
};

/** Records two failures of `unit` and one of `e2e`, and gives the report that lists their newest records. */
async function flakyReport(h: Setup): Promise<ChecksReport> {
  const flaky = h.app.get(FlakyTestRepository);
  await flaky.record({ ...FLAKY_DRAFT, runId: 'run-1', test: 'unit', failedLog: 'old unit failure' });
  await flaky.record({
    ...FLAKY_DRAFT,
    runId: 'run-2',
    test: 'unit',
    failedLog: 'new unit failure, Bearer abc123secret',
  });
  await flaky.record({ ...FLAKY_DRAFT, runId: 'run-2', test: 'e2e', failedLog: 'e2e failure' });
  const [, unit, e2e] = await flaky.failedLogs([1, 2, 3]);
  return {
    ...REPORT,
    flaky: [
      { test: 'unit', count: 2, runs: ['run-1', 'run-2'], newestId: unit.id },
      { test: 'e2e', count: 1, runs: ['run-2'], newestId: e2e.id },
    ],
  };
}

describe('TuningLogs', () => {
  afterEach(() => jest.restoreAllMocks());

  it('writes the newest failed log of each listed flaky test as a file, with a secret masked', async () => {
    const h = await setup(null);
    try {
      const report = await flakyReport(h);
      await h.app.get(ChecksReportRepository).store({
        backlogId: 1,
        repository: 'web',
        eventKey: 'checks-report:web:slower:run-8',
        report: JSON.stringify(report),
        createdAt: h.clock.iso(),
      });
      h.clock.advance(1000);
      h.writeOutput(CHECK_OUTPUT);

      await h.logs.write('tune-1', 1, 'web', 'ada');

      const [unit, e2e] = report.flaky ?? [];
      expect(readFileSync(h.fileOf(flakyLogFile('unit', unit.newestId)), 'utf8')).toBe('new unit failure, Bearer ***');
      expect(readFileSync(h.fileOf(flakyLogFile('e2e', e2e.newestId)), 'utf8')).toBe('e2e failure');
      expect(h.store.names('tune-1')).toHaveLength(4);
    } finally {
      await h.close();
    }
  });

  it('writes no flaky file and says so when the failed logs cannot be read, and still writes the two others', () =>
    withSetup(async (h) => {
      const warned: string[] = [];
      jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void warned.push(String(message)));
      h.writeOutput(CHECK_OUTPUT);
      jest.spyOn(h.app.get(FlakyTestRepository), 'failedLogs').mockRejectedValue(new Error('the database is gone'));
      await seedFlaky(h.app, 'run-1', 'web', 'unit');

      await expect(h.logs.write('tune-1', 1, 'web', 'ada')).resolves.toBeUndefined();

      expect(h.store.names('tune-1')).toEqual([CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE]);
      expect(warned).toEqual(['tune-1 starts without the failed log of the flaky tests: the database is gone']);
    }));

  it('writes the whole log of the job that ends last and the whole output of the costliest check', () =>
    withSetup(async (h) => {
      h.writeOutput(CHECK_OUTPUT);

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(readFileSync(h.fileOf(CI_LAST_JOB_FILE), 'utf8')).toBe(JOB_LOG);
      expect(readFileSync(h.fileOf(COSTLIEST_CHECK_FILE), 'utf8')).toBe(CHECK_OUTPUT);
      expect(h.store.names('tune-1')).toEqual([CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE]);
    }));

  it('masks a secret in both files', () =>
    withSetup(async (h) => {
      h.fake.setTrace('login with Bearer abc123secret now');
      h.writeOutput('Authorization: token-value');

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(readFileSync(h.fileOf(CI_LAST_JOB_FILE), 'utf8')).toBe('login with Bearer *** now');
      expect(readFileSync(h.fileOf(COSTLIEST_CHECK_FILE), 'utf8')).toBe('Authorization: ***');
    }));

  it('still writes the check output when the log of the job cannot be read, and says so', () =>
    withSetup(async (h) => {
      const warned: string[] = [];
      jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void warned.push(String(message)));
      h.writeOutput(CHECK_OUTPUT);
      jest.spyOn(h.fake, 'readJobTrace').mockRejectedValue(new Error('code host is down'));

      await expect(h.logs.write('tune-1', 1, 'web', 'ada')).resolves.toBeUndefined();

      expect(h.store.names('tune-1')).toEqual([COSTLIEST_CHECK_FILE]);
      expect(warned).toEqual(['tune-1 starts without the log of the CI job that ends last: code host is down']);
    }));

  it('writes no file when the stored report cannot be read, says so, and never rejects', () =>
    withSetup(async (h) => {
      const warned: string[] = [];
      jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void warned.push(String(message)));
      h.writeOutput(CHECK_OUTPUT);
      jest
        .spyOn(h.app.get(ChecksReportRepository), 'latestBefore')
        .mockRejectedValue(new Error('the database is gone'));

      await expect(h.logs.write('tune-1', 1, 'web', 'ada')).resolves.toBeUndefined();

      expect(h.store.names('tune-1')).toEqual([]);
      expect(warned).toEqual([
        'tune-1 starts without the log of the CI job that ends last and the output of the check that costs most: the database is gone',
      ]);
    }));

  it('writes no check output file when the check kept none, and says so', () =>
    withSetup(async (h) => {
      const warned: string[] = [];
      jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => void warned.push(String(message)));

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(h.store.names('tune-1')).toEqual([CI_LAST_JOB_FILE]);
      expect(warned).toEqual(['tune-1 starts without the output of the check that costs most: no output was kept']);
    }));

  it('writes nothing for a report that names no job and no check', () =>
    withSetup(
      async (h) => {
        await h.logs.write('tune-1', 1, 'web', 'ada');

        expect(h.store.names('tune-1')).toEqual([]);
      },
      { ...REPORT, lastJob: null, costliestCheck: null },
    ));

  it('writes nothing when the repository has no stored report', () =>
    withSetup(async (h) => {
      h.writeOutput(CHECK_OUTPUT);

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(h.store.names('tune-1')).toEqual([]);
    }, null));

  it('writes the newest failed log of a flaky test recorded after the stored report', () =>
    withSetup(async (h) => {
      h.writeOutput(CHECK_OUTPUT);
      h.clock.advance(HOUR);
      const late = await seedFlaky(h.app, 'run-3', 'web', 'e2e', {
        createdAt: h.clock.iso(),
        failedLog: 'late failure',
      });

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(readFileSync(h.fileOf(flakyLogFile('e2e', late.id)), 'utf8')).toBe('late failure');
    }));

  it('writes the newest failed log of a flaky test when the repository has no stored report', () =>
    withSetup(async (h) => {
      const recorded = await seedFlaky(h.app, 'run-1', 'web', 'unit', { failedLog: 'unit failure' });

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(readFileSync(h.fileOf(flakyLogFile('unit', recorded.id)), 'utf8')).toBe('unit failure');
      expect(h.store.names('tune-1')).toEqual([flakyLogFile('unit', recorded.id)]);
    }, null));

  it('writes only the flaky logs recorded since the last merged tuning task started', () =>
    withSetup(async (h) => {
      await seedFlaky(h.app, 'run-1', 'web', 'earlier', { createdAt: '2026-12-20T10:00:00.000Z' });
      await seedDoneRun(h.app, 'tune-run', '2026-12-22T10:00:00.000Z', {
        backlogId: 1,
        taskId: 'tune-web',
        tunesChecks: 'web',
        mergeOutcome: MERGED_OUTCOME,
        createdAt: '2026-12-21T10:00:00.000Z',
      });
      const since = await seedFlaky(h.app, 'run-2', 'web', 'since', {
        createdAt: '2026-12-23T10:00:00.000Z',
        failedLog: 'since failure',
      });

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(h.store.names('tune-1')).toEqual([flakyLogFile('since', since.id)]);
    }, null));

  it('notes the tuning run on the operation that reads its flaky logs', () =>
    withSetup(async (h) => {
      h.writeOutput(CHECK_OUTPUT);

      const { report } = await reportOf({ kind: 'pass', name: 'backlog pass' }, () =>
        h.logs.write('tune-1', 1, 'web', 'ada'),
      );

      expect(report.tuned).toEqual(['tune-1']);
    }));
});
