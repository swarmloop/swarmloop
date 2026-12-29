import 'reflect-metadata';
import { agentsFor } from '../../config/agents/agents';
import { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import { AppConfig } from '../../config/env/env';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { REASON } from '../../contract/reasons/reason-words';
import { inOperation } from '../../core/runtime/operation';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../history/documents/document.repository';
import { StepStatEntity, type RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { writeRunState } from '../../history/run-state';
import { RuntimeCooldownRepository } from '../../history/waits/runtime-cooldown.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { cooldownKeys } from '../../steps/shared/limits/limit-failover';
import { countQueries } from '../../testing/query-count.spec-helpers';
import { meterOf } from '../../testing/page-load.spec-helpers';
import { fakeConnection } from '../../testing/fakes/fake-connection';
import { createTestApp } from '../../testing/test-app';
import type { TestApp } from '../../testing/test-app';
import { watchRunReads } from '../../testing/run-reads.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { STOP_CLEANUP } from '../commands/halting/stopped-cleanup';
import { DiskGuard } from '../housekeeping/disk-guard';
import { Reconciler } from './reconciler';

const FAR = '2999-01-01T00:00:00.000Z';

/** Waits that do not end in a pass: each one looks at a different kind of fact, and none is due until `FAR`. */
const WAITS = [
  { code: ERROR_CODES.RUNTIME_LIMIT, message: 'limited' },
  { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'host is down', retryAt: FAR },
  { code: REASON.asksPlanner, message: 'asked the planner' },
  { code: REASON.sameInput, message: 'same input' },
  { code: ERROR_CODES.DISK_LOW, message: 'no free disk' },
  { code: ERROR_CODES.GIT_AUTH, message: 'the connection needs a reconnect' },
];

/** The people who start the runs of the pass; the machine's own runs have none. */
const STARTERS = ['ann', 'bob', null];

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

  it('sends the same statements for 3 and for 30 waiting runs whose waits do not end', async () => {
    const runs = app.app.get(RunRepository);
    const visits = app.app.get(VisitRepository);
    const credentials = app.app.get(PersonalCredentials);
    const cooldowns = app.app.get(RuntimeCooldownRepository);
    jest.spyOn(app.app.get(DiskGuard), 'hasFreeSpace').mockResolvedValue(false);
    const claude = fakeConnection({ id: 'claude', fields: ['ANTHROPIC_API_KEY'] });
    await credentials.store(claude, 'ann', { ANTHROPIC_API_KEY: 'sk-ant-ann-4d1e8f7a2b9c' }, null);
    await credentials.store(claude, 'bob', { ANTHROPIC_API_KEY: 'sk-ant-bob-91c0a5e3d7f2' }, null);
    // The parents of the subtasks, each started by a person, so a subtask takes the credentials of its parent's starter.
    const parents = await Promise.all(
      STARTERS.map((starter, at) => storeRun(runs, runs.newWaitingRun(`parent-${at}`, '/target', starter))),
    );
    let added = 0;
    // Each run has a visit, so the pass reads the last attempt of the waits that name an outage by it.
    const addWaiting = async (): Promise<RunEntity> => {
      const name = `wait-${added}`;
      const starter = STARTERS[added % STARTERS.length] ?? null;
      const parent = added % 2 === 1 ? parents[added % parents.length] : undefined;
      const run = parent
        ? await runs.openSubtask(name, parent.id, 'a', starter)
        : await storeRun(runs, runs.newWaitingRun(name, '/target', starter));
      writeRunState(run, { status: 'waiting', currentStep: 'implement', reason: WAITS[added++ % WAITS.length] });
      await storeRun(runs, run);
      await visits.saveStat(
        Object.assign(new StepStatEntity(), {
          runId: run.id,
          step: 'implement',
          attempt: 1,
          attemptId: `attempt-${name}`,
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-01T00:00:01.000Z',
          durationMs: 1000,
          status: 'waiting',
        }),
      );
      // Every runtime the run may use is cooling until far ahead, for the credentials it uses.
      const runtimes = agentsFor(app.app.get(AppConfig).env, run, run.currentStep).map((agent) => agent.runtime);
      for (const key of await cooldownKeys(run, runtimes, runs, credentials)) {
        await cooldowns.set(key, Date.parse(FAR), false);
      }
      return run;
    };
    await addWaiting();
    await addWaiting();
    await addWaiting();
    const pass = () =>
      countQueries(app.app, () =>
        inOperation({ kind: 'pass', name: 'reconciler pass' }, () => app.app.get(Reconciler).resumeWaits()),
      );

    await app.settled();
    const few = await pass();
    while (added < 30) await addWaiting();
    await app.settled();
    const many = await pass();

    expect(few.statements).toBeGreaterThan(0);
    expect(many.statements).toBe(few.statements);
    expect(many.statements).toBeLessThanOrEqual(15 + 2 * 0);
    expect(few.findings).toEqual([]);
    expect(many.findings).toEqual([]);
  });
});
