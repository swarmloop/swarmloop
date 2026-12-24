import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { meterOf } from '../../testing/page-load.spec-helpers';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { watchRunReads } from '../../testing/run-reads.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { STOP_CLEANUP } from '../commands/stopped-cleanup';
import { Reconciler } from './reconciler';

const MERGED = { merged: { demo: { sha: 'abc', by: 'queue', at: '2026-05-01T10:00:00Z', url: null } } };

describe('the reconciler pass reads only the runs it acts on', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  /** A run that is merged and freed: nothing in a pass acts on it. */
  async function settled(runs: RunRepository, key: string, parentRunId?: RunEntity): Promise<RunEntity> {
    const run = parentRunId ? await runs.openSubtask(key, parentRunId.id, 'a') : await runs.openWaiting(key, '/target');
    writeRunState(run, { status: 'done', currentStep: 'done', merge: MERGED });
    run.workspace = 'removed';
    return storeRun(runs, run);
  }

  async function acted(runs: RunRepository, key: string, change: Parameters<typeof writeRunState>[1], epic = false) {
    const run = await runs.openWaiting(key, '/target');
    writeRunState(run, change);
    if (epic) run.epicAt = '2026-01-01T00:00:00.000Z';
    return storeRun(runs, run);
  }

  it('reads the runs in the states it acts on and none of the settled runs or of a closed epic', async () => {
    const runs = app.app.get(RunRepository);
    const settledKeys: string[] = [];
    for (let at = 0; at < 15; at++) settledKeys.push((await settled(runs, `done-${at}`)).key);
    const closedEpic = await settled(runs, 'epic-closed');
    closedEpic.epicAt = '2026-01-01T00:00:00.000Z';
    await storeRun(runs, closedEpic);
    settledKeys.push(closedEpic.key, (await settled(runs, 'epic-closed-a', closedEpic)).key);

    await acted(runs, 'idle', { status: 'waiting', currentStep: 'implement' });
    await acted(runs, 'timed', {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'host is down' },
    });
    await acted(runs, 'stopped', { status: 'stopped', currentStep: 'implement' });
    await acted(
      runs,
      'epic-between',
      {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'running' },
      },
      true,
    );
    const moved = await acted(runs, 'moved-on', { status: 'waiting', currentStep: 'implement' });
    const documents = app.app.get(DocumentRepository);
    await documents.putDocument(moved, STOP_CLEANUP, 'implement');
    const readKeys = watchRunReads(runs);

    await app.app.get(Reconciler).reconcileAll();

    const read = new Set(await readKeys());
    expect(settledKeys.filter((key) => read.has(key))).toEqual([]);
    for (const key of ['idle', 'timed', 'stopped', 'epic-between', 'moved-on']) expect(read).toContain(key);
    expect((await documents.latestNonEmptyOfKind(STOP_CLEANUP)).map(({ runId }) => runId)).toEqual([]);
  });

  it('reads the plan chats of every waiting run in the same statements, and looks at each of them', async () => {
    const runs = app.app.get(RunRepository);
    const meter = meterOf(app);
    const chat = app.app.get(PlanChatStore);
    // Each message waits for the model host until a far time, so the pass looks at it and takes nothing.
    const waitingRun = async (name: string) => {
      await acted(runs, name, { status: 'stopped', currentStep: 'implement' });
      await chat.appendEntry(name, {
        key: `message-${name}`,
        role: 'person',
        author: 'ana',
        text: `go on with ${name}`,
        at: '2026-01-01T00:00:00.000Z',
        state: 'pending',
        wait: {
          on: 'model-host',
          since: '2026-01-01T00:00:00.000Z',
          message: 'down',
          retryAt: '2999-01-01T00:00:00.000Z',
        },
      });
    };
    const pass = () => meter.measure(() => app.app.get(Reconciler).resumeWaits());

    await waitingRun('waiting-1');
    await waitingRun('waiting-2');
    await app.settled();
    await pass();
    const few = await pass();
    for (const name of ['waiting-3', 'waiting-4', 'waiting-5']) await waitingRun(name);
    await app.settled();
    const many = await pass();

    expect(many.statements).toBe(few.statements);
    for (const name of ['waiting-1', 'waiting-2', 'waiting-3', 'waiting-4', 'waiting-5']) {
      expect(many.strings.some((text) => text.includes(`go on with ${name}`))).toBe(true);
    }
  });
});
