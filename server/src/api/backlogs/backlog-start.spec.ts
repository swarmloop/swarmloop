import 'reflect-metadata';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../history/files/attachment-store';
import type { CommandService } from '../../pipeline/commands/command.service';
import { BacklogStartPort } from '../../pipeline/backlog/scheduling/start-port';
import type { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { BacklogStart } from './backlog-start';
import type { RunCommandsService } from '../run-commands/run-commands.service';
import type { RunQueriesService } from '../run-queries/run-queries.service';
import { RunsController } from '../runs.controller';

const agents = { main: { implement: [{ runtime: 'claude', model: 'm' }] } };

function doubles() {
  const plan = { key: 'task-1', prompt: 'Ship it', phases: [], phasesGiven: false, projects: ['web', 'server'] };
  const runs = { plan: jest.fn().mockResolvedValue(plan) };
  const commands = {
    submit: jest.fn().mockResolvedValue({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } }),
  };
  const settings = { read: jest.fn().mockResolvedValue({ agents }) };
  const root = mkdtempSync(join(tmpdir(), 'backlog-start-'));
  const files = new AttachmentStore(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })), new FakeClock());
  return { runs, commands, settings, files };
}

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
    const port = new BacklogStartPort();
    new BacklogStart(
      port,
      scheduled.runs as unknown as RunCommandsService,
      scheduled.commands as unknown as CommandService,
      scheduled.settings as unknown as UserSettingRepository,
      scheduled.files,
    ).onModuleInit();
    await port.start({
      key: 'task-1',
      prompt: 'Ship it',
      projects: ['web', 'server'],
      owner: 'ada',
      from: 'backlog-task-1',
      files: [],
    });

    expect(scheduled.runs.plan).toHaveBeenCalledWith(
      { key: 'task-1', prompt: 'Ship it', projects: ['web', 'server'] },
      'ada',
    );
    const [type, key, payload, options] = scheduled.commands.submit.mock.calls[0] as unknown[];
    const [postedType, postedKey, postedPayload, postedOptions] = posted.commands.submit.mock.calls[0] as unknown[];
    expect([type, key, payload]).toEqual([postedType, postedKey, postedPayload]);
    expect(options).toEqual({ create: (postedOptions as { create: unknown }).create });
    expect((options as { create: unknown }).create).toEqual({ targetPath: null, startedBy: 'ada', agents });
  });

  it('starts with no stored agents when the owner has no settings', async () => {
    const test = doubles();
    test.settings.read.mockResolvedValue(null);
    const port = new BacklogStartPort();
    new BacklogStart(
      port,
      test.runs as unknown as RunCommandsService,
      test.commands as unknown as CommandService,
      test.settings as unknown as UserSettingRepository,
      test.files,
    ).onModuleInit();
    await port.start({
      key: 'task-1',
      prompt: 'Ship it',
      projects: ['web'],
      owner: 'ada',
      from: 'backlog-task-1',
      files: [],
    });
    expect(test.commands.submit.mock.calls[0]?.[3]).toEqual({
      create: { targetPath: null, startedBy: 'ada', agents: null },
    });
  });
});

describe('BacklogStart key', () => {
  it('returns the key of the session the server opened', async () => {
    const test = doubles();
    test.runs.plan.mockResolvedValue({
      key: 'task-1--2',
      prompt: 'Ship it',
      phases: [],
      phasesGiven: false,
      projects: ['web'],
    });
    const port = new BacklogStartPort();
    new BacklogStart(
      port,
      test.runs as unknown as RunCommandsService,
      test.commands as unknown as CommandService,
      test.settings as unknown as UserSettingRepository,
      test.files,
    ).onModuleInit();
    await expect(
      port.start({
        key: 'task-1',
        prompt: 'Ship it',
        projects: ['web'],
        owner: 'ada',
        from: 'backlog-task-1',
        files: [],
      }),
    ).resolves.toBe('task-1--2');
    expect(test.commands.submit.mock.calls[0]?.[1]).toBe('task-1--2');
  });
});

describe('BacklogStart files', () => {
  it('moves the files of the task into the run key before the start is submitted, and a replayed start does not fail', async () => {
    const test = doubles();
    const port = new BacklogStartPort();
    new BacklogStart(
      port,
      test.runs as unknown as RunCommandsService,
      test.commands as unknown as CommandService,
      test.settings as unknown as UserSettingRepository,
      test.files,
    ).onModuleInit();
    const staged = await test.files.stage('mockup.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [staged.id]);
    const stray = await test.files.stage('stray.png', Buffer.from('png'));
    await test.files.claim('backlog-task-7', [stray.id]);
    const start = {
      key: 'task-1',
      prompt: 'Ship it',
      projects: ['web'],
      owner: 'ada',
      from: 'backlog-task-7',
      files: ['mockup.png'],
    };
    let seen: string[] = [];
    test.commands.submit.mockImplementation(() => {
      seen = test.files.names('task-1');
      return Promise.resolve({ value: { key: 'task-1', status: 'started' }, receipt: { commandId: 'c-1' } });
    });
    await port.start(start);
    expect(seen).toEqual(['mockup.png']);
    expect(test.files.names('task-1')).not.toContain('stray.png');
    expect(test.files.names('backlog-task-7')).toEqual(['stray.png']);
    await expect(port.start(start)).resolves.toBe('task-1');
    expect(test.files.names('task-1')).toEqual(['mockup.png']);
  });
});

describe('BacklogStartPort', () => {
  it('refuses a start until the API registers its function', async () => {
    await expect(
      new BacklogStartPort().start({
        key: 'a',
        prompt: 'p',
        projects: [],
        owner: 'ada',
        from: 'backlog-task-1',
        files: [],
      }),
    ).rejects.toThrow('cannot start');
  });
});
