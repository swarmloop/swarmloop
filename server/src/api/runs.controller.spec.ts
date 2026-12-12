import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import type { CommandService } from '../pipeline/commands/command.service';
import type { RunCommandsService } from './run-commands/run-commands.service';
import type { RunQueriesService } from './run-queries/run-queries.service';
import { httpStatus, RunsController } from './runs.controller';
import type { UserSettingRepository } from '../history/accounts/user-setting.repository';

function controllerWith(runs: object = {}, commands: object = {}, settings: object = {}): RunsController {
  return new RunsController(
    {} as RunQueriesService,
    runs as RunCommandsService,
    commands as CommandService,
    { read: jest.fn().mockResolvedValue(null), ...settings } as unknown as UserSettingRepository,
  );
}

/** A command service whose handler answered with `value` for the run at revision 4. */
function answering(value: object): { submit: jest.Mock } {
  return {
    submit: jest.fn().mockResolvedValue({ value, receipt: { commandId: 'c-1', revision: 4, state: 'idle' } }),
  };
}

describe('httpStatus', () => {
  it('answers a started run with 202', () => {
    expect(httpStatus({ key: 'proj-1', status: 'started' })).toBe(202);
  });

  it('answers a done or stopped run with 200', () => {
    expect(httpStatus({ key: 'proj-1', status: 'done' })).toBe(200);
    expect(httpStatus({ key: 'proj-1', status: 'stopped' })).toBe(200);
  });
});

describe('RunsController', () => {
  it('answers 400 when part, q or cursor is given twice', () => {
    const controller = controllerWith();
    for (const repeated of [
      ['a', 'b'],
      ['all', 'done'],
    ]) {
      expect(() => controller.list(undefined, repeated as unknown as string)).toThrow(BadRequestException);
      expect(() => controller.list(repeated as unknown as string)).toThrow(BadRequestException);
      expect(() => controller.list('all', 'a', repeated as unknown as string)).toThrow(BadRequestException);
    }
  });

  it('answers 400 when backlog, outcome or ended is given twice, before it reads their values', () => {
    const controller = controllerWith();
    const repeated = ['a', 'b'] as unknown as string;
    expect(() => controller.list(undefined, undefined, undefined, repeated)).toThrow(/each given once/);
    expect(() => controller.list(undefined, undefined, undefined, undefined, repeated)).toThrow(/each given once/);
    expect(() => controller.list(undefined, undefined, undefined, undefined, undefined, repeated)).toThrow(
      /each given once/,
    );
  });

  it('answers 400 in plain words for an unknown outcome and an unreadable ended', () => {
    const controller = controllerWith();
    expect(() => controller.list(undefined, undefined, undefined, undefined, 'done')).toThrow(/outcome is one of/);
    expect(() => controller.list(undefined, undefined, undefined, undefined, undefined, 'x..y')).toThrow(/ended is/);
  });

  it('passes the filters to the queries, and none when they are absent or empty', async () => {
    const list = jest.fn().mockResolvedValue({});
    const controller = new RunsController(
      { list } as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    await controller.list('done', 'x', undefined, 'core', 'failed', '2026-12-01T00:00:00.000Z..');
    expect(list).toHaveBeenLastCalledWith({
      part: 'done',
      q: 'x',
      cursor: undefined,
      backlog: 'core',
      outcome: 'failed',
      ended: { from: '2026-12-01T00:00:00.000Z', to: null },
    });
    await controller.list('all', undefined, undefined, '', '', '');
    expect(list).toHaveBeenLastCalledWith({ part: 'all', q: '', cursor: undefined });
  });

  it('passes the paging of the events to the queries', async () => {
    const page = { events: [], next: null };
    const queries = { stepEventPage: jest.fn().mockResolvedValue(page) };
    const controller = new RunsController(
      queries as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    expect(await controller.events('proj-1', 'commit', '4', '50')).toBe(page);
    expect(queries.stepEventPage).toHaveBeenCalledWith('proj-1', { step: 'commit', after: '4', limit: '50' });
  });

  it('passes the key, step and attempt of a log to the queries', async () => {
    const queries = { stepLog: jest.fn().mockResolvedValue({ text: 'log', length: 3 }) };
    const controller = new RunsController(
      queries as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    expect(await controller.stepLog('proj-1', 'plan', 'a-1')).toBe('log');
    expect(queries.stepLog).toHaveBeenCalledWith('proj-1', 'plan', 'a-1', { tail: undefined, from: undefined });
    await controller.stepLog('proj-1', 'plan');
    expect(queries.stepLog).toHaveBeenLastCalledWith('proj-1', 'plan', null, { tail: undefined, from: undefined });
  });

  it('passes the run key and the call id of a call-texts read to the queries', async () => {
    const queries = { callTexts: jest.fn().mockResolvedValue({ request: 'ask', response: 'answer' }) };
    const controller = new RunsController(
      queries as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    expect(await controller.callTexts('proj-1', 7)).toEqual({ request: 'ask', response: 'answer' });
    expect(queries.callTexts).toHaveBeenCalledWith('proj-1', 7);
  });

  it('answers the keys a prompt would fetch', async () => {
    const runs = { ticketKeys: jest.fn().mockResolvedValue({ keys: ['PROJ-12'] }) };
    expect(await controllerWith(runs).ticketKeys({ prompt: 'Do PROJ-12' }, 'octocat')).toEqual({ keys: ['PROJ-12'] });
    expect(runs.ticketKeys).toHaveBeenCalledWith({ prompt: 'Do PROJ-12' }, 'octocat');
  });

  it('sets 202 when a created run starts', async () => {
    const runs = { plan: jest.fn().mockResolvedValue({ key: 'proj-1', phases: [], phasesGiven: false, projects: [] }) };
    const commands = answering({ key: 'proj-1', status: 'started' });
    const response = { status: jest.fn() };
    const result = await controllerWith(runs, commands).create(
      { key: 'proj-1', prompt: 'Ship it' },
      response,
      'octocat',
    );
    expect(result).toEqual({ key: 'proj-1', status: 'started', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(commands.submit).toHaveBeenCalledWith('start', 'proj-1', expect.any(Object), {
      idempotencyKey: undefined,
      expectedRevision: undefined,
      create: { targetPath: null, startedBy: 'octocat', agents: null },
    });
    expect(response.status).toHaveBeenCalledWith(202);
  });

  it('sets 200 when a run is stopped', async () => {
    const commands = answering({ key: 'proj-9', status: 'stopped' });
    const response = { status: jest.fn() };
    const result = await controllerWith({}, commands).stop('proj-9', response, 'octocat');
    expect(commands.submit).toHaveBeenCalledWith('stop', 'proj-9', {}, expect.objectContaining({ actor: 'octocat' }));
    expect(result).toEqual({ key: 'proj-9', status: 'stopped', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('sends Skip task through the command door with the task id', async () => {
    const commands = answering({ key: 'proj-9', status: 'started' });
    const result = await controllerWith({}, commands).skipTask('proj-9', { taskId: 'column', expectedRevision: 4 });
    expect(result).toEqual({ key: 'proj-9', status: 'started', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(commands.submit).toHaveBeenCalledWith(
      'skip',
      'proj-9',
      { taskId: 'column' },
      {
        idempotencyKey: undefined,
        expectedRevision: 4,
      },
    );
  });

  it('sets 200 when a rebase finds the run done', async () => {
    const commands = answering({ key: 'proj-2', status: 'done' });
    const response = { status: jest.fn() };
    const result = await controllerWith({}, commands).rebase('proj-2', response);
    expect(result).toEqual({ key: 'proj-2', status: 'done', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('passes the signed-in person to the command of an answer', async () => {
    const commands = answering({ key: 'proj-4' });
    await controllerWith({}, commands).answers('proj-4', { answers: [] }, undefined, 'ann');
    expect(commands.submit).toHaveBeenCalledWith(
      'answer',
      'proj-4',
      { answers: [], source: 'person' },
      expect.objectContaining({ actor: 'ann' }),
    );
  });

  it("marks the Resume of the route as a person's and keeps the answer", async () => {
    const commands = answering({ key: 'proj-3', status: 'started' });
    const response = { status: jest.fn() };
    const result = await controllerWith({}, commands).resume('proj-3', { prompt: 'go' }, response);
    expect(result).toEqual({ key: 'proj-3', status: 'started', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(commands.submit).toHaveBeenCalledWith(
      'resume',
      'proj-3',
      { prompt: 'go', by: 'person' },
      expect.any(Object),
    );
  });
});
