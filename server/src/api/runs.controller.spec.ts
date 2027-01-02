import 'reflect-metadata';
import type { CommandService } from '../pipeline/commands/command.service';
import type { RunCommandsService } from './run-commands/run-commands.service';
import type { RunQueriesService } from './run-queries/run-queries.service';
import { httpStatus, RunsController } from './runs.controller';
import type { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { fakeHour } from '../testing/page-load.spec-helpers';
import { buildScenario, DONE_RUN, EPIC, FAILED_RUN, RUNNING_RUN } from '../testing/live-pages-scenario.spec-helpers';
import { addLongStepHistory } from '../testing/long-step-history.spec-helpers';
import { countQueries, operationEnded } from '../testing/query-count.spec-helpers';
import { addFigureHistory, addRecordedHistory, WAITING_RUN } from '../testing/recorded-routes.spec-helpers';
import { createTestApp, type TestApp } from '../testing/test-app';

function controllerWith(runs: object = {}, commands: object = {}, settings: object = {}): RunsController {
  return new RunsController(
    {} as RunQueriesService,
    runs as RunCommandsService,
    commands as CommandService,
    { read: jest.fn().mockResolvedValue(null), ...settings } as unknown as UserSettingRepository,
  );
}

/** A command service whose command ends with `outcome`, at revision 4 of the run. */
function acceptingWith(outcome: Promise<unknown>): { accept: jest.Mock; outcome: jest.Mock; receiptOf: jest.Mock } {
  return {
    accept: jest.fn().mockResolvedValue({ command: { id: 'c-1' }, run: {}, replayed: false }),
    outcome: jest.fn().mockReturnValue(outcome),
    receiptOf: jest.fn().mockResolvedValue({ commandId: 'c-1', revision: 4, state: 'idle' }),
  };
}

/** A command service whose handler answered with `value` for the run at revision 4. */
function answering(value: object): ReturnType<typeof acceptingWith> {
  return acceptingWith(Promise.resolve(value));
}

describe('httpStatus', () => {
  it('answers a started run with 202', () => {
    expect(httpStatus({ key: 'proj-1', status: 'started' })).toBe(202);
  });

  it('answers a done or stopped run with 200', () => {
    expect(httpStatus({ key: 'proj-1', status: 'done' })).toBe(200);
    expect(httpStatus({ key: 'proj-1', status: 'stopped' })).toBe(200);
  });

  it('answers a taken command with 202', () => {
    expect(httpStatus({ taken: true, key: 'proj-1', commandId: 'c-1', revision: 4, state: 'working' })).toBe(202);
  });
});

describe('RunsController', () => {
  it('passes the filters to the queries, and none when they are absent or empty', async () => {
    const list = jest.fn().mockResolvedValue({});
    const controller = new RunsController(
      { list } as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    await controller.list({
      part: 'done',
      q: 'x',
      backlog: 'core',
      outcome: 'failed',
      ended: '2026-12-01T00:00:00.000Z..',
    });
    expect(list).toHaveBeenLastCalledWith({
      part: 'done',
      q: 'x',
      cursor: undefined,
      backlog: 'core',
      outcome: 'failed',
      ended: { from: '2026-12-01T00:00:00.000Z', to: null },
    });
    await controller.list({ part: 'all', backlog: '', outcome: '', ended: '', parent: '' });
    expect(list).toHaveBeenLastCalledWith({ part: 'all', q: '', cursor: undefined });
    await controller.list({ part: 'all', parent: 'PROJ-9' });
    expect(list).toHaveBeenLastCalledWith({ part: 'all', q: '', cursor: undefined, parent: 'PROJ-9' });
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
    expect(await controller.events('proj-1', { step: 'commit', after: '4', limit: '50' })).toBe(page);
    expect(queries.stepEventPage).toHaveBeenCalledWith('proj-1', { step: 'commit', after: '4', limit: '50' });
  });

  it('passes the key, step and attempt of a log to the queries', async () => {
    const page = { text: 'log', length: 3, from: 0, messages: [] };
    const queries = { stepLog: jest.fn().mockResolvedValue(page) };
    const controller = new RunsController(
      queries as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    expect(await controller.stepLog('proj-1', 'plan', { attempt: 'a-1' })).toBe(page);
    expect(queries.stepLog).toHaveBeenCalledWith('proj-1', 'plan', 'a-1', { tail: undefined, from: undefined });
    await controller.stepLog('proj-1', 'plan', {});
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

  it('passes the run key, and the kind of a document, to the tab reads', async () => {
    const queries = {
      conversation: jest.fn().mockResolvedValue({ composer: 'plan' }),
      brief: jest.fn().mockResolvedValue({ decisions: [] }),
      document: jest.fn().mockResolvedValue({ kind: 'requirements', body: 'b', createdAt: 't' }),
    };
    const controller = new RunsController(
      queries as unknown as RunQueriesService,
      {} as RunCommandsService,
      {} as CommandService,
      {} as UserSettingRepository,
    );
    expect(await controller.conversation('proj-1')).toEqual({ composer: 'plan' });
    expect(await controller.brief('proj-1')).toEqual({ decisions: [] });
    expect(await controller.document('proj-1', 'requirements')).toEqual({
      kind: 'requirements',
      body: 'b',
      createdAt: 't',
    });
    expect(queries.conversation).toHaveBeenCalledWith('proj-1');
    expect(queries.brief).toHaveBeenCalledWith('proj-1');
    expect(queries.document).toHaveBeenCalledWith('proj-1', 'requirements');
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
    // The actor is passed so that the command's end reaches the person who created the run.
    expect(commands.accept).toHaveBeenCalledWith('start', 'proj-1', expect.any(Object), {
      idempotencyKey: undefined,
      expectedRevision: undefined,
      create: { targetPath: null, startedBy: 'octocat', agents: null },
      actor: 'octocat',
    });
    expect(response.status).toHaveBeenCalledWith(202);
  });

  it('sets 200 when a run is stopped', async () => {
    const commands = answering({ key: 'proj-9', status: 'stopped' });
    const response = { status: jest.fn() };
    const result = await controllerWith({}, commands).stop('proj-9', response, 'octocat');
    expect(commands.accept).toHaveBeenCalledWith('stop', 'proj-9', {}, expect.objectContaining({ actor: 'octocat' }));
    expect(result).toEqual({ key: 'proj-9', status: 'stopped', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('sends Skip task through the command door with the task id', async () => {
    const commands = answering({ key: 'proj-9', status: 'started' });
    const response = { status: jest.fn() };
    const result = await controllerWith({}, commands).skipTask(
      'proj-9',
      { taskId: 'column', expectedRevision: 4 },
      response,
    );
    expect(result).toEqual({ key: 'proj-9', status: 'started', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(commands.accept).toHaveBeenCalledWith(
      'skip',
      'proj-9',
      { taskId: 'column' },
      {
        idempotencyKey: undefined,
        expectedRevision: 4,
      },
    );
    expect(response.status).not.toHaveBeenCalled();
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
    await controllerWith({}, commands).answers('proj-4', { answers: [] }, { status: jest.fn() }, undefined, 'ann');
    expect(commands.accept).toHaveBeenCalledWith(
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
    expect(commands.accept).toHaveBeenCalledWith(
      'resume',
      'proj-3',
      { prompt: 'go', by: 'person' },
      expect.any(Object),
    );
  });

  it('passes the signed-in person to the command of a Remove', async () => {
    const commands = answering({ key: 'proj-5' });
    await controllerWith({}, commands).remove('proj-5', { status: jest.fn() }, undefined, undefined, 'ann');
    expect(commands.accept).toHaveBeenCalledWith('remove', 'proj-5', {}, expect.objectContaining({ actor: 'ann' }));
  });
});

describe('a command still at work', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('answers 202 taken with its id after 8 s', async () => {
    const commands = acceptingWith(new Promise(() => undefined));
    const response = { status: jest.fn() };
    const answer = controllerWith({}, commands).stop('proj-9', response, 'octocat');
    await jest.advanceTimersByTimeAsync(8_000);
    expect(await answer).toEqual({ taken: true, key: 'proj-9', commandId: 'c-1', revision: 4, state: 'idle' });
    expect(response.status).toHaveBeenCalledWith(202);
  });
});

/** The visits of a step that waited long, for the run that has many. */
const MANY_VISITS = 12;

describe('the run routes as requests', () => {
  let app: TestApp;
  let cookie: string;

  beforeAll(async () => {
    fakeHour();
    app = await createTestApp();
    const scenario = await buildScenario(app);
    await addRecordedHistory(app);
    await addFigureHistory(app, scenario);
    await addLongStepHistory(app, FAILED_RUN);
    await addLongStepHistory(app, DONE_RUN, { rounds: MANY_VISITS, prefix: 'many-' });
    cookie = (await app.sessionCookie('test-admin')).cookie;
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app.close();
  });

  /** The page of `path` counted after one warm-up request on the same session, and how it ended. */
  async function counted(path: string, operation: string) {
    const get = () => fetch(`${app.url}${path}`, { headers: { cookie } });
    await (await get()).text();
    const ended = operationEnded(operation);
    const read = await countQueries(app.app, async () => {
      const answer = await get();
      const body = (await answer.json()) as { visits?: { attemptId: string | null; slowestPrepared?: unknown }[] };
      return { status: answer.status, body, report: await ended };
    });
    return { ...read, statements: read.result.report.statements.length };
  }

  // A step page also reads its starter's saved settings once (RunSettings), which names the agent the step shows.
  it.each([
    ['a plain run', `/runs/${WAITING_RUN}`, 'GET /runs/:key', 15],
    ['a backlog task', `/runs/${RUNNING_RUN}`, 'GET /runs/:key', 15],
    ['an epic', `/runs/${EPIC}`, 'GET /runs/:key', 16],
    ['a finished run', `/runs/${DONE_RUN}`, 'GET /runs/:key', 15],
    ['the brief', `/runs/${RUNNING_RUN}/brief`, 'GET /runs/:key/brief', 8],
    ['the conversation', `/runs/${RUNNING_RUN}/conversation`, 'GET /runs/:key/conversation', 8],
    ['a document', `/runs/${EPIC}/documents/requirements`, 'GET /runs/:key/documents/:kind', 8],
    ['a running implement step', `/runs/${RUNNING_RUN}/steps/implement`, 'GET /runs/:key/steps/:step', 9],
    ['a finished implement step', `/runs/${FAILED_RUN}/steps/implement`, 'GET /runs/:key/steps/:step', 9],
    ['the checks step', `/runs/${RUNNING_RUN}/steps/checks`, 'GET /runs/:key/steps/:step', 9],
    ['the code review step', `/runs/${DONE_RUN}/steps/code-review`, 'GET /runs/:key/steps/:step', 9],
    // A part also reads the starter of its parent, by primary key.
    ['a reviewer step', `/runs/${EPIC}-b/steps/code-review-code`, 'GET /runs/:key/steps/:step', 10],
  ])('answers %s', async (_name, path, operation, budget) => {
    const { statements, findings, result } = await counted(path, operation);
    expect(result.status).toBe(200);
    expect(statements).toBeLessThanOrEqual(budget);
    expect(findings).toEqual([]);
  });

  it('reads what three long waits waited for together, not once for each visit', async () => {
    const { statements, findings, result } = await counted(
      `/runs/${FAILED_RUN}/steps/checks`,
      'GET /runs/:key/steps/:step',
    );
    expect(result.body.visits?.filter((visit) => visit.slowestPrepared)).toHaveLength(3);
    expect(statements).toBeLessThanOrEqual(10);
    expect(findings).toEqual([]);
  });

  it('reads what twelve long waits waited for with the statements of three', async () => {
    const three = await counted(`/runs/${FAILED_RUN}/steps/checks`, 'GET /runs/:key/steps/:step');
    const many = await counted(`/runs/${DONE_RUN}/steps/checks`, 'GET /runs/:key/steps/:step');
    expect(many.result.body.visits?.filter((visit) => visit.slowestPrepared)).toHaveLength(MANY_VISITS);
    expect(many.statements).toBe(three.statements);
    expect(many.statements).toBeLessThanOrEqual(10);
    expect(many.findings).toEqual([]);
  });

  it('reads the attempts and texts of three review rounds together, not once for each round', async () => {
    const { statements, findings, result } = await counted(
      `/runs/${FAILED_RUN}/steps/code-review-code`,
      'GET /runs/:key/steps/:step',
    );
    expect(result.body.visits?.map((visit) => visit.attemptId)).toEqual(['reviewing-0', 'reviewing-1', 'reviewing-2']);
    expect(statements).toBeLessThanOrEqual(10);
    expect(findings).toEqual([]);
  });
});
