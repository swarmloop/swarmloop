import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import { agentStateDir } from '../sandbox/launch/launch';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { seedSession } from './memory-agent-steps';
import { BlockAgentRunner } from './result-answer';
import { RunCommandsService } from '../api/run-commands/run-commands.service';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON, STOP_NOTE } from '../contract/states/run-state';
import type { Subtask } from '../contract/steps/subtask';
import { DocumentRepository } from '../history/documents/document.repository';
import { CommandEntity, type RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { save } from './runs.spec-helpers';

const KEY = 'PROJ-480';

const task = (id: string): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

describe('a person’s Stop and Resume of an epic', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const documents = () => flow.app.app.get(DocumentRepository);
  const commands = () => flow.app.app.get(RunCommandsService);
  const child = async (id: string) => (await runs().findRun(`${KEY}-${id}`))!;

  async function epicWithTasks(): Promise<void> {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(
      parent,
      'subtasks',
      `${JSON.stringify([task('a'), task('b'), task('c'), task('d'), task('e')])}\n`,
    );
    await flow.app.pipeline.step('implement', KEY);
  }

  async function setState(
    run: RunEntity,
    status: string,
    reason?: { code: string; message: string; retryAt?: string },
    step = 'implement',
  ): Promise<void> {
    writeRunState(run, { status, currentStep: step, ...(reason ? { reason } : {}) });
    await storeRun(runs(), run);
  }

  it('stops a running task and one waiting on an outage, resumes those, and leaves a task the person stopped before and a plain waiting one', async () => {
    await epicWithTasks();
    const running = await child('a');
    running.activeAttempt = 'attempt-1';
    await setState(running, 'running');
    await setState(await child('b'), 'waiting', {
      code: ERROR_CODES.HOST_UNAVAILABLE,
      message: 'The host is down.',
      retryAt: new Date(flow.app.clock.now() + 60 * 60_000).toISOString(),
    });
    await setState(await child('d'), 'waiting', { code: REASON.ciTimeout, message: 'CI did not answer.' }, 'pipeline');
    // Part e is one its epic has not launched: no start has taken it, so a Stop leaves it alone.
    await setState(await child('e'), 'waiting', undefined, 'requirements');
    await setState(await child('c'), 'blocked', { code: REASON.stopped, message: STOP_NOTE });
    await storeRun(runs(), (await runs().findRun(KEY))!);

    await commands().stop(KEY);
    await flow.tick();

    expect(await documents().latestBody(KEY, 'epic_stopped_tasks')).toBe(`${KEY}-a\n${KEY}-b\n${KEY}-d`);
    expect(storedState(await child('a')).reason?.code).toBe(REASON.stopped);
    expect(storedState(await child('b')).reason?.code).toBe(REASON.stopped);
    expect(storedState(await child('c')).reason?.code).toBe(REASON.stopped);
    expect(storedState(await child('d')).reason?.code).toBe(REASON.stopped);
    expect(storedState(await child('e')).reason?.code).not.toBe(REASON.stopped);
    await assertInvariants(flow.app);

    const record = await documents().latestDocument(KEY, 'epic_stopped_tasks');
    await commands().resume(KEY);
    await flow.app.settled();
    await flow.tick();

    expect(await documents().latestBody(KEY, 'epic_stopped_tasks')).toBe('');
    const resumed = await flow.app.app
      .get(DataSource)
      .getRepository(CommandEntity)
      .find({ where: { type: 'resume' } });
    const keys = resumed.map((command) => command.idempotencyKey).filter((key) => key?.startsWith('epic-resume-'));
    expect(keys.sort()).toEqual([
      `epic-resume-${KEY}-a-${record?.id}`,
      `epic-resume-${KEY}-b-${record?.id}`,
      `epic-resume-${KEY}-d-${record?.id}`,
    ]);
    expect(storedState(await child('c')).reason?.code).toBe(REASON.stopped);
    await assertInvariants(flow.app);
  });

  it('does not let a machine resume of an epic resume the tasks a person stopped', async () => {
    await epicWithTasks();
    await setState(await child('c'), 'blocked', { code: REASON.stopped, message: STOP_NOTE });
    const parent = (await runs().findRun(KEY))!;
    await documents().putDocument(parent, 'epic_stopped_tasks', `${KEY}-c`);

    await commands().resume(KEY, undefined, { by: 'machine', level: null });
    await flow.app.settled();

    expect(await documents().latestBody(KEY, 'epic_stopped_tasks')).toBe(`${KEY}-c`);
    expect(storedState(await child('c')).reason?.code).toBe(REASON.stopped);
    await assertInvariants(flow.app);
  });
});

describe('a person’s Stop and Resume of an epic whose part asks its planner', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      blocks: new BlockAgentRunner({ plan: [{ block: { decision: 'Ids are numbers.' } }] }),
    });
    flow.fastWaits();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);
  const runs = () => get(RunRepository);
  const documents = () => get(DocumentRepository);

  it('stops the part that asks, resumes it once, and leaves its question to the epic’s planner', async () => {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(parent, 'contract', '- api (owner a): the api\n');
    await documents().putDocument(parent, 'subtasks', `${JSON.stringify([task('a')])}\n`);
    const { root } = flow.app;
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(root, KEY, 'plan'), { recursive: true });
    const runtime = agentFor(get(AppConfig).env, parent, 'plan').runtime;
    await seedSession(get(AgentStepRepository), KEY, 'plan', { chatId: 'chat-1', runtime });
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();

    // Part a waits in research with a question for its epic's planner, which has not answered yet.
    const part = (await runs().findRun(`${KEY}-a`))!;
    await documents().putDocument(part, 'repos', 'demo\n');
    await documents().putDocument(part, 'questions', '- Which type are the ids?\n');
    writeRunState(part, {
      status: 'waiting',
      currentStep: 'research',
      facts: { asksPlanner: true, epicPlanner: true },
    });
    await storeRun(runs(), part);

    expect((await get(RunQueriesService).flow(`${KEY}-a`)).sentence).toContain("epic's planner");
    await get(RunCommandsService).stop(KEY);
    await flow.tick();

    expect(await documents().latestBody(KEY, 'epic_stopped_tasks')).toBe(`${KEY}-a`);
    expect(storedState((await runs().findRun(`${KEY}-a`))!).reason?.code).toBe(REASON.stopped);
    expect((await get(RunQueriesService).flow(KEY)).items).toEqual([]);

    const record = await documents().latestDocument(KEY, 'epic_stopped_tasks');
    await get(RunCommandsService).resume(KEY);
    await flow.app.settled();
    await flow.tick();

    // The Resume of the epic sends one resume to the part, and the record of stopped parts is empty again.
    expect(await documents().latestBody(KEY, 'epic_stopped_tasks')).toBe('');
    const resumed = await get(DataSource)
      .getRepository(CommandEntity)
      .find({ where: { type: 'resume' } });
    expect(resumed.map((command) => command.idempotencyKey).filter((key) => key?.startsWith('epic-resume-'))).toEqual([
      `epic-resume-${KEY}-a-${record?.id}`,
    ]);

    // The question is still the epic's planner's: nobody else is asked.
    expect((await get(RunQueriesService).flow(KEY)).items).toEqual([]);

    // The harness leaves the resume command unexecuted, so the resumed part's wait is set as its step leaves it:
    // part a waits in research for the epic's planner again.
    const resumedPart = (await runs().findRun(`${KEY}-a`))!;
    writeRunState(resumedPart, { status: 'waiting', currentStep: 'research' });
    await storeRun(runs(), resumedPart);
    const before = flow.launched.length;
    await flow.app.pipeline.step('implement', KEY);
    await flow.app.settled();

    // The epic's planner answered it: the answer reached the part, the part started, and nothing is open.
    expect(await documents().latestBody(`${KEY}-a`, 'answers')).toContain('Ids are numbers.');
    expect(flow.launched.slice(before)).toEqual([`${KEY}-a`]);
    expect((await get(RunQueriesService).flow(KEY)).items).toEqual([]);
    expect(await documents().latestBody(KEY, 'subtask_questions')).toBeFalsy();
    expect(JSON.parse((await documents().latestBody(`${KEY}-a`, 'question_record')) ?? '[]')).toEqual([]);
  });
});
