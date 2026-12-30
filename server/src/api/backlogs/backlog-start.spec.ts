import 'reflect-metadata';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CI_LAST_JOB_FILE, COSTLIEST_CHECK_FILE, MAIN_FAILED_JOB_FILE } from '../../core/files/brief-folders';
import { attachmentsDir } from '../../history/files/run-paths';
import type { ChecksReportRepository } from '../../history/checks-figures/checks-report.repository';
import type { ChecksReportInputs } from '../../history/checks-figures/report-inputs';
import type { FlakyTestRepository } from '../../history/stats/flaky-test.repository';
import type { ChecksReport } from '../../pipeline/backlog/checks-report/report-figures';
import { TuningLogs } from '../../pipeline/backlog/checks-report/tuning-logs';
import type { RepositoryHost } from '../../steps/shared/git-work/repository-host';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../history/files/attachment-store';
import { REASON } from '../../contract/states/run-state';
import { storedState, writeRunState } from '../../history/run-state';
import { isPlannedRun } from '../../history/backlog/task-rows';
import type { BacklogRepository } from '../../history/backlog/backlog.repository';
import type { RunEntity } from '../../history/entities';
import type { RunRepository } from '../../history/runs/run.repository';
import type { CommandService } from '../../pipeline/commands/command.service';
import { BacklogStartPort, type BacklogStart as Start } from '../../pipeline/backlog/scheduling/start-port';
import type { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { BacklogStart } from './backlog-start';
import type { RunCommandsService } from '../run-commands/run-commands.service';
import type { RunQueriesService } from '../run-queries/run-queries.service';
import { RunsController } from '../runs.controller';

const agents = { main: { implement: [{ runtime: 'claude', model: 'm' }] } };

function doubles(row: Partial<RunEntity> = { title: null }) {
  const plan = { key: 'task-1', prompt: 'Ship it', phases: [], phasesGiven: false, projects: ['web', 'server'] };
  const runs = { plan: jest.fn().mockResolvedValue(plan) };
  const commands = {
    assertCredentials: jest.fn().mockResolvedValue(undefined),
    submit: jest.fn().mockResolvedValue({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } }),
    accept: jest.fn().mockResolvedValue({ command: { id: 'c-1', key: 'task-1' }, run: null, replayed: false }),
    outcome: jest.fn().mockResolvedValue({ key: 'task-1', status: 'started' }),
    receiptOf: jest.fn().mockResolvedValue({ commandId: 'c-1' }),
  };
  const settings = { read: jest.fn().mockResolvedValue({ agents }) };
  const root = mkdtempSync(join(tmpdir(), 'backlog-start-'));
  const clock = new FakeClock();
  const files = new AttachmentStore(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })), clock);
  const stored = { backlogId: 4, parentRunId: null, ...row } as RunEntity;
  const backlog = { paused: false };
  const runRows = {
    change: jest.fn(async (_key: string, apply: (run: RunEntity) => void) => {
      apply(stored);
      return stored;
    }),
    changeUnlessBacklogPaused: jest.fn(async (_key: string, apply: (run: RunEntity) => void) => {
      if (backlog.paused) return null;
      apply(stored);
      return stored;
    }),
  };
  const backlogs = { noting: jest.fn(<T>(_key: string, change: () => Promise<T>) => change()) };
  const host = { failedMainJob: jest.fn().mockResolvedValue(null), readJobLog: jest.fn().mockResolvedValue('') };
  const reports = { latestBefore: jest.fn().mockResolvedValue(null) };
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const inputs = { lastTuningMerge: jest.fn().mockResolvedValue(null), flakySince: jest.fn().mockResolvedValue([]) };
  const tuning = new TuningLogs(
    reports as unknown as ChecksReportRepository,
    { failedLogs: jest.fn().mockResolvedValue([]) } as unknown as FlakyTestRepository,
    host as unknown as RepositoryHost,
    files,
    config,
    clock,
    inputs as unknown as ChecksReportInputs,
  );
  return { runs, commands, settings, files, clock, runRows, backlogs, stored, backlog, host, reports, tuning, root };
}

/** The start of the doubles, registered on a port, as the API registers it. */
function started(test: ReturnType<typeof doubles>): BacklogStartPort {
  const port = new BacklogStartPort();
  new BacklogStart(
    port,
    test.runs as unknown as RunCommandsService,
    test.runRows as unknown as RunRepository,
    test.backlogs as unknown as BacklogRepository,
    test.commands as unknown as CommandService,
    test.settings as unknown as UserSettingRepository,
    test.files,
    test.clock,
    test.host as unknown as RepositoryHost,
    test.tuning,
  ).onModuleInit();
  return port;
}

const request = (extra: Partial<Start> = {}): Start => ({
  key: 'task-1',
  revision: 0,
  title: 'Ship the field',
  prompt: 'Ship it',
  projects: ['web', 'server'],
  owner: 'ada',
  from: 'task-1',
  files: [],
  mains: [{ repository: 'web', state: 'green' }],
  ...extra,
});

describe('BacklogStart', () => {
  it('starts a task with the command and the create options that POST /runs dispatches', async () => {
    const posted = doubles();
    const controller = new RunsController(
      {} as RunQueriesService,
      posted.runs as unknown as RunCommandsService,
      posted.commands as unknown as CommandService,
      posted.settings as unknown as UserSettingRepository,
    );
    await controller.create(
      { key: 'task-1', prompt: 'Ship it', projects: ['web', 'server'] },
      { status: jest.fn() },
      'ada',
    );

    const scheduled = doubles();
    await started(scheduled).start(request());

    const [type, key, payload, options] = scheduled.commands.submit.mock.calls[0] as unknown[];
    const [postedType, postedKey, postedPayload, postedOptions] = posted.commands.accept.mock.calls[0] as unknown[];
    expect([type, key, payload]).toEqual([postedType, postedKey, postedPayload]);
    expect(options).toEqual({ create: (postedOptions as { create: unknown }).create });
    expect((options as { create: unknown }).create).toEqual({ targetPath: null, startedBy: 'ada', agents });
  });

  it('starts the row that holds the key: the plan keeps the key and no other session is opened', async () => {
    const test = doubles();
    await started(test).start(request());

    expect(test.runs.plan).toHaveBeenCalledWith(
      { key: 'task-1', prompt: 'Ship it', projects: ['web', 'server'] },
      'ada',
      true,
    );
    expect(test.commands.submit.mock.calls[0]?.[1]).toBe('task-1');
  });

  it('gives the run the owner and the agents of the person, and the title of the task when the run has none', async () => {
    const test = doubles({ title: null });
    await started(test).start(request());

    expect(test.stored).toMatchObject({ startedBy: 'ada', agents, title: 'Ship the field' });
  });

  it('stores the claimed run as queued for its turn, so it holds its place until its first step is claimed', async () => {
    const test = doubles();
    await started(test).start(request());

    expect(storedState(test.stored)).toMatchObject({ state: 'waiting', reason: { code: REASON.queued } });
  });

  it('records the state of main the task started on', async () => {
    const test = doubles();
    await started(test).start(request({ mains: [{ repository: 'web', state: 'red' }] }));

    expect(test.stored.mainAtStart).toEqual([{ repository: 'web', state: 'red' }]);
  });

  it('keeps the title a run has', async () => {
    const test = doubles({ title: 'Research title' });
    await started(test).start(request());

    expect(test.stored.title).toBe('Research title');
  });

  it("starts the run's time at the start, not when the task was added", async () => {
    const test = doubles({ title: null, createdAt: '2026-01-01T00:00:00.000Z' });
    await started(test).start(request());

    expect(test.stored.createdAt).toBe(test.clock.iso());
    expect(test.stored.ownerSince).toBe(test.clock.iso());
  });

  it("asks for the owner's credentials before the run leaves its wait, and a missing one starts nothing", async () => {
    const test = doubles({ title: null });
    test.commands.assertCredentials.mockRejectedValue(new Error('no credential for claude'));

    await expect(started(test).start(request())).rejects.toThrow('no credential for claude');

    expect(test.commands.assertCredentials).toHaveBeenCalledWith({ targetPath: null, startedBy: 'ada', agents });
    expect(test.commands.submit).not.toHaveBeenCalled();
    expect(test.stored).toEqual({ backlogId: 4, parentRunId: null, title: null });
  });

  it('starts nothing for a task whose backlog is paused, and leaves its files and its run as they were', async () => {
    const test = doubles({ title: null });
    const staged = await test.files.stage('mockup.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [staged.id]);
    test.backlog.paused = true;

    await expect(started(test).start(request({ from: 'backlog-task-7', files: ['mockup.png'] }))).resolves.toBe(
      'paused',
    );

    expect(test.commands.submit).not.toHaveBeenCalled();
    expect(test.runRows.change).not.toHaveBeenCalled();
    expect(test.files.names('backlog-task-7')).toEqual(['mockup.png']);
    expect(test.files.names('task-1')).toEqual([]);
    expect(test.stored).toEqual({ backlogId: 4, parentRunId: null, title: null });
  });

  it('tells the backlog about the claim and about the return of a start that failed, so the brief files hear them', async () => {
    const test = doubles({ title: null });
    test.commands.submit.mockRejectedValue(new Error('no start'));

    await expect(started(test).start(request())).rejects.toThrow('no start');

    expect(test.backlogs.noting.mock.calls.map(([key]) => key)).toEqual(['task-1', 'task-1']);
  });

  it('leaves a run that is working as it is when the submit fails after the claim took it', async () => {
    const test = doubles();
    test.commands.submit.mockImplementation(() => {
      writeRunState(test.stored, { status: 'running', ownerPid: 1, at: test.clock.iso() });
      return Promise.reject(new Error('late'));
    });

    await expect(started(test).start(request())).rejects.toThrow('late');

    expect(storedState(test.stored).state).toBe('working');
  });

  it('starts with no stored agents when the owner has no settings', async () => {
    const test = doubles();
    test.settings.read.mockResolvedValue(null);
    await started(test).start(request({ projects: ['web'] }));

    expect(test.commands.submit.mock.calls[0]?.[3]).toEqual({
      create: { targetPath: null, startedBy: 'ada', agents: null },
    });
    expect(test.stored.agents).toBeNull();
  });
});

describe('BacklogStart files', () => {
  it('copies the files of the task into the run key before the start is submitted, keeps the task its own and does not fail on a replay', async () => {
    const test = doubles();
    const port = started(test);
    const staged = await test.files.stage('mockup.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [staged.id]);
    const stray = await test.files.stage('stray.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [stray.id]);
    const start = request({ from: 'backlog-task-7', files: ['mockup.png'] });
    let seen: string[] = [];
    test.commands.submit.mockImplementation(() => {
      seen = test.files.names('task-1');
      return Promise.resolve({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } });
    });
    await port.start(start);
    expect(seen).toEqual(['mockup.png']);
    expect(test.files.names('task-1')).not.toContain('stray.png');
    expect(test.files.names('backlog-task-7')).toEqual(['mockup.png', 'stray.png']);
    await expect(port.start(start)).resolves.toBe('started');
    expect(test.files.names('task-1')).toEqual(['mockup.png']);
  });

  it('starts a task whose file was removed, and copies the others', async () => {
    const test = doubles();
    const staged = await test.files.stage('mockup.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [staged.id]);

    await expect(
      started(test).start(request({ from: 'backlog-task-7', files: ['mockup.png', 'gone.png'] })),
    ).resolves.toBe('started');

    expect(test.files.names('task-1')).toEqual(['mockup.png']);
  });

  it('puts the run back to planned when the files cannot be copied, and leaves nothing submitted', async () => {
    const test = doubles();
    jest.spyOn(test.files, 'copyPresent').mockRejectedValue(new Error('disk full'));

    await expect(started(test).start(request({ from: 'backlog-task-7', files: ['mockup.png'] }))).rejects.toThrow(
      'disk full',
    );

    expect(test.commands.submit).not.toHaveBeenCalled();
    expect(isPlannedRun(test.stored)).toBe(true);
  });

  it('leaves the files of a task that holds them under its own key where they are', async () => {
    const test = doubles();
    const staged = await test.files.stage('mockup.png', Buffer.from('png'));
    await test.files.claim('task-1', [staged.id]);

    await started(test).start(request({ from: 'task-1', files: ['mockup.png'] }));

    expect(test.files.names('task-1')).toEqual(['mockup.png']);
  });

  describe('of a run that fixes main', () => {
    const failed = { name: 'unit tests', trace: 'line 1\nline 2\nline 3', url: 'https://host.example/jobs/9' };
    const mainFile = (test: ReturnType<typeof doubles>) =>
      join(attachmentsDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: test.root })), 'task-1'), MAIN_FAILED_JOB_FILE);

    it("writes the whole log of main's failed job into the files of a run that fixes main, beside the task's files, before the start is submitted", async () => {
      const test = doubles({ title: null, fixesMain: 'web' });
      test.host.failedMainJob.mockResolvedValue(failed);
      const staged = await test.files.stage('mockup.png', Buffer.from('png'));
      await test.files.claim('backlog-task-7', [staged.id]);
      let seen: string[] = [];
      test.commands.submit.mockImplementation(() => {
        seen = test.files.names('task-1');
        return Promise.resolve({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } });
      });

      await started(test).start(request({ from: 'backlog-task-7', files: ['mockup.png'] }));

      expect(seen).toEqual([MAIN_FAILED_JOB_FILE, 'mockup.png']);
      expect(readFileSync(mainFile(test), 'utf8')).toBe(failed.trace);
    });

    it('writes no main log when main has no failed job', async () => {
      const test = doubles({ title: null, fixesMain: 'web' });

      await started(test).start(request());

      expect(test.files.names('task-1')).toEqual([]);
    });

    it('writes no main log for a task that fixes nothing', async () => {
      const test = doubles({ title: null, fixesMain: null });
      test.host.failedMainJob.mockResolvedValue(failed);

      await started(test).start(request());

      expect(test.files.names('task-1')).toEqual([]);
    });

    it("starts the run without a main log when main's failed job cannot be read", async () => {
      const test = doubles({ title: null, fixesMain: 'web' });
      test.host.failedMainJob.mockRejectedValue(new Error('code host is down'));

      await expect(started(test).start(request())).resolves.toBe('started');

      expect(test.files.names('task-1')).toEqual([]);
      expect(isPlannedRun(test.stored)).toBe(false);
    });
  });
});

describe('BacklogStart of a run that tunes the checks', () => {
  const report: ChecksReport = {
    repository: 'web',
    runs: 20,
    checksMedianMs: 1,
    ciMedianMs: 1,
    checks: [],
    jobs: [],
    lastJob: { name: 'test', runKey: 'run-7', project: 'acme/web', jobId: 42 },
    costliestCheck: null,
    previous: null,
    tuningBetween: null,
  };
  const log = Array.from({ length: 300 }, (_, index) => `line ${index}`).join('\n');
  const tuning = () => doubles({ title: null, tunesChecks: 'web', backlogId: 4 });

  it("writes the whole log of the CI job that ends last into the run's files before the start is submitted", async () => {
    const test = tuning();
    test.reports.latestBefore.mockResolvedValue({ report: JSON.stringify(report) });
    test.host.readJobLog.mockResolvedValue(log);
    let seen: string[] = [];
    test.commands.submit.mockImplementation(() => {
      seen = test.files.names('task-1');
      return Promise.resolve({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } });
    });

    await started(test).start(request());

    expect(seen).toEqual([CI_LAST_JOB_FILE]);
    expect(
      readFileSync(
        join(attachmentsDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: test.root })), 'task-1'), CI_LAST_JOB_FILE),
        'utf8',
      ),
    ).toBe(log);
    expect(test.reports.latestBefore).toHaveBeenCalledWith(4, 'web', test.clock.iso());
  });

  it('starts the run without the log when the code host cannot be read', async () => {
    const test = tuning();
    test.reports.latestBefore.mockResolvedValue({ report: JSON.stringify(report) });
    test.host.readJobLog.mockRejectedValue(new Error('code host is down'));

    await expect(started(test).start(request())).resolves.toBe('started');

    expect(test.files.names('task-1')).toEqual([]);
    expect(isPlannedRun(test.stored)).toBe(false);
  });

  it('writes no tuning file for a task that tunes nothing', async () => {
    const test = doubles({ title: null, tunesChecks: null, backlogId: 4 });
    test.reports.latestBefore.mockResolvedValue({ report: JSON.stringify(report) });
    test.host.readJobLog.mockResolvedValue(log);

    await started(test).start(request());

    expect(test.files.names('task-1')).not.toContain(CI_LAST_JOB_FILE);
    expect(test.files.names('task-1')).not.toContain(COSTLIEST_CHECK_FILE);
  });

  it('still gives a run that fixes main its main-failed-job.txt', async () => {
    const test = doubles({ title: null, fixesMain: 'web', tunesChecks: null, backlogId: 4 });
    test.host.failedMainJob.mockResolvedValue({ name: 'unit tests', trace: 'boom', url: '' });

    await started(test).start(request());

    expect(test.files.names('task-1')).toEqual([MAIN_FAILED_JOB_FILE]);
  });
});

describe('BacklogStartPort', () => {
  it('refuses a start until the API registers its function', async () => {
    await expect(new BacklogStartPort().start(request())).rejects.toThrow('cannot start');
  });
});
