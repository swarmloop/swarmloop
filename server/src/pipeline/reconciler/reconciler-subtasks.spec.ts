import 'reflect-metadata';
import { memoryAgentSteps, seedSession } from '../../testing/memory-agent-steps';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { Subtask } from '../../contract/steps/subtask';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { save } from '../../testing/runs.spec-helpers';
import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { agentFor } from '../../config/agents/agents';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { SERVER_INSTANCE } from '../../core/runtime/server-instance';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { RunEntity } from '../../history/entities';
import { sessionHome } from '../../history/accounts/session-group';
import { agentStateDir } from '../../sandbox/launch/launch';
import { Reconciler } from './reconciler';
import { launchingDoor } from '../../testing/agent-door.spec-helpers';
import { SubtaskPort } from '../subtasks/port';
import { specPlanning } from '../subtasks/port.spec-helpers';

const KEY = 'PROJ-500';

const greenTask: Subtask = {
  id: 'a',
  title: 'Task a',
  description: 'Do a.',
  depends: [],
  files: [],
  proof: 'a.spec.ts',
  status: 'green',
};

/** A split parent that waits for one running subtask, with the fingerprint of its last pass recorded or not. */
async function waitingParent(app: TestApp, recorded: boolean, blocked = false) {
  const runs = app.app.get(RunRepository);
  const parent = await save(runs, KEY, 'implement', 'waiting');
  parent.epicAt = '2026-01-01T00:00:00.000Z';
  writeRunState(
    parent,
    blocked
      ? { status: 'waiting', reason: { code: ERROR_CODES.SUBTASK_BLOCKED, message: 'subtask a is blocked' } }
      : { status: 'waiting', reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'running' } },
  );
  await storeRun(runs, parent);
  const child = await save(runs, `${KEY}-a`, 'research', 'running');
  child.parentRunId = parent.id;
  child.taskId = 'a';
  await storeRun(runs, child);
  if (recorded) await runs.recordSubtaskFingerprint(parent, await runs.subtaskFingerprint(parent));
  return { runs, child };
}

describe('reconciler and the subtasks of a parent', () => {
  let app: TestApp;
  let resumed: string[];
  let keys: string[];

  beforeEach(async () => {
    app = await createTestApp();
    resumed = [];
    keys = [];
    jest.spyOn(app.app.get(SubtaskPort), 'resumeParent').mockImplementation(async (parent, key) => {
      resumed.push(parent.key);
      keys.push(key);
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const ticks = async (count: number) => {
    for (let tick = 0; tick < count; tick++) await app.app.get(Reconciler).resumeSubtaskParents();
  };

  it('does not resume a waiting parent whose subtasks did not change', async () => {
    await waitingParent(app, true);

    await ticks(3);

    expect(resumed).toEqual([]);
  });

  it('resumes a parent once when a subtask changed without an event', async () => {
    const { runs, child } = await waitingParent(app, true);
    writeRunState(child, { status: 'done', currentStep: 'done' });
    await storeRun(runs, child);

    await ticks(1);

    expect(resumed).toEqual([KEY]);
  });

  it('resumes a waiting parent once at startup, whatever its subtasks did, with a key that names the server start', async () => {
    await waitingParent(app, true);

    await app.app.get(Reconciler).resumeSubtaskParents(true);

    expect(resumed).toEqual([KEY]);
    expect(keys).toEqual([`place-start-${KEY}-${SERVER_INSTANCE}`]);
  });

  it('resumes a parent with no fingerprint', async () => {
    await waitingParent(app, false);

    await ticks(1);

    expect(resumed).toEqual([KEY]);
  });

  it('resumes a parent whose subtasks say green for a child whose merge is recorded, whatever the fingerprint', async () => {
    const { runs, child } = await waitingParent(app, false);
    const parent = (await runs.findRun(KEY))!;
    await app.app.get(DocumentRepository).putDocument(parent, 'subtasks', `${JSON.stringify([greenTask])}\n`);
    writeRunState(child, {
      status: 'done',
      currentStep: 'done',
      merge: { merged: { demo: { sha: 'abc', by: null, at: '2026-11-19T00:07:10.000Z', url: null } } },
    });
    await storeRun(runs, child);
    await runs.recordSubtaskFingerprint(parent, await runs.subtaskFingerprint(parent));

    await ticks(1);

    expect(resumed).toEqual([KEY]);
  });

  it('wakes a parent blocked with SUBTASK_BLOCKED when a subtask changed, and leaves it when nothing changed', async () => {
    const { runs, child } = await waitingParent(app, true, true);

    await ticks(2);
    expect(resumed).toEqual([]);

    writeRunState(child, { status: 'done', currentStep: 'done' });
    await storeRun(runs, child);
    await ticks(1);

    expect(resumed).toEqual([KEY]);
  });
});

describe('the agents of an epic parent and of its subtasks', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp({
      env: { AGENTS_SUBTASK_PLAN: 'claude:claude-sonnet-5-5:medium' },
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it("keeps a subtask's agents at the effort of the subtask tier", async () => {
    const { runs, child } = await waitingParent(app, true);
    const parent = (await runs.findRun(KEY))!;
    parent.epicAt = '2026-11-13T10:00:00.000Z';
    await storeRun(runs, parent);

    const { env } = app.app.get(AppConfig);

    expect(agentFor(env, child, 'plan')).toEqual({
      runtime: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      helpers: [{ runtime: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }],
    });
  });

  it("runs the parent's answer to a subtask question at the epic effort", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmloop-reconciler-subtasks-'));
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(agentStateDir(dir, KEY, sessionHome('plan')), { recursive: true });
    const steps = memoryAgentSteps();
    await seedSession(steps, KEY, 'plan', { runtime: 'claude', chatId: 'chat-1' });
    const parent = { key: KEY, targetPath: dir, agentCalls: 0, spentUsd: 0, epicAt: '2026-11-13T10:00:00.000Z' };
    const launch = jest.fn().mockResolvedValue({
      responseText: 'use the shared helper',
      resultValue: { decision: 'use the shared helper' },
      chatId: 'chat-1',
      tokensIn: 0,
      tokensOut: 0,
      usd: 0,
      killReason: null,
      exitCode: 0,
      resumed: true,
      calls: 1,
      samples: [],
      durationMs: 0,
      startedAt: '',
      finishedAt: '',
    });
    const env = testEnv({
      SWARMLOOP_ROOT: dir,
      EPIC_EFFORT: 'xhigh',
      AGENTS_PLAN: 'claude:claude-opus-5-5:high',
      AGENTS_SUBTASK_PLAN: 'claude:claude-sonnet-5-5:medium',
    });
    const runs = { findRun: async (key: string) => ({ key }) } as never;
    const documents = {
      latestBody: async (_key: string, kind: string) =>
        ['research_result', 'plan_result', 'implementation_result', 'part_start'].includes(kind) ? null : 'app\n',
      latestDocument: async () => null,
      putDocument: async () => undefined,
    } as never;
    const door = launchingDoor(launch, [], steps);
    const visits = {
      finishVisit: async () => ({ id: 1 }),
      listStats: async () => [],
      hasAgentVisit: async () => false,
    } as never;
    const config = new AppConfig(env);
    const clock = new FakeClock();
    const port = new SubtaskPort(
      runs,
      documents,
      { submit: async () => undefined } as never,
      visits,
      config,
      clock,
      {} as never,
      { originOf: async () => null } as never,
      { of: async () => null } as never,
      specPlanning(door, visits, documents, config, clock, runs),
      {} as never,
    );

    await port.answer(
      { run: parent, startedAt: '2026-11-13T10:00:00.000Z' } as never,
      { key: `${KEY}-a` } as RunEntity,
      { id: 'a' } as never,
      'contract',
    );

    expect(launch.mock.calls[0][0]).toMatchObject({ effort: 'xhigh', effortNote: 'epic' });
  });
});
