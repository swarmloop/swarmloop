import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { Logger } from '@nestjs/common';
import { CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE } from '../../../core/files/brief-folders';
import { checkOutputPath } from '../../../core/output/check-output';
import { ChecksReportRepository } from '../../../history/checks-figures/checks-report.repository';
import { AttachmentStore } from '../../../history/files/attachment-store';
import { attachmentsDir, root } from '../../../history/files/run-paths';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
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
};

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
  const logs = new TuningLogs(reports, host, store, db.config, db.clock);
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

describe('TuningLogs', () => {
  afterEach(() => jest.restoreAllMocks());

  it('writes the whole log of the job that ends last and the whole output of the costliest check', () =>
    withSetup(async (h) => {
      h.writeOutput(CHECK_OUTPUT);

      await h.logs.write('tune-1', 1, 'web', 'ada');

      expect(readFileSync(h.fileOf(CI_LAST_JOB_FILE), 'utf8')).toBe(JOB_LOG);
      expect(readFileSync(h.fileOf(COSTLIEST_CHECK_FILE), 'utf8')).toBe(CHECK_OUTPUT);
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
});
