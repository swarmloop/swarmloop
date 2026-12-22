import { BACKLOG_PLANNER_ACTOR, stoppedWords } from '../contract/states/state-words';
import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { parseSubtasks, type Subtask } from '../contract/steps/subtask';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { CommandService } from '../pipeline/commands/command.service';
import { PlannerRunPort } from '../pipeline/backlog/planner/run-port';
import { Reconciler } from '../pipeline/reconciler/reconciler';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { REASON, STOP_NOTE } from '../contract/states/run-state';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { save } from './runs.spec-helpers';

const KEY = 'PROJ-470';
const MINUTE = 60_000;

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

describe('a person’s Stop holds', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let removed: number;
  let sandboxStops: () => Promise<'gone' | 'unknown'>;

  beforeEach(async () => {
    removed = 0;
    flow = await createFlowHarness(KEY, {
      sandboxCalls: {
        stopRun: () => {
          const answer = sandboxStops();
          void answer.then((result) => {
            if (result === 'gone') removed += 1;
          });
          return answer;
        },
      },
    });
    sandboxStops = () => flow.sandbox.calls.stopRun();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const documents = () => flow.app.app.get(DocumentRepository);

  it('stores STOPPED during a visit when docker does not answer, and removes the container on a later tick', async () => {
    const run = await save(runs(), KEY, 'implement', 'running');
    run.activeAttempt = 'attempt-1';
    run.stepStartedAt = new Date(flow.app.clock.now()).toISOString();
    await storeRun(runs(), run);
    flow.dockerSilent(10 * MINUTE);

    const result = await flow.app.pipeline.stop(KEY, 'octocat');

    expect(result.message).not.toContain('is still running');
    const stopped = (await runs().findRun(KEY))!;
    expect(stopped.status).toBe('stopped');
    expect(storedState(stopped).reason).toMatchObject({
      code: REASON.stopped,
      message: stoppedWords('octocat'),
      by: 'octocat',
      since: expect.any(String),
    });
    expect(await documents().latestBody(KEY, 'stop_cleanup')).toBe('implement');
    await assertInvariants(flow.app);

    const reconciler = flow.app.app.get(Reconciler);
    await reconciler.reconcileAll();
    expect(await documents().latestBody(KEY, 'stop_cleanup')).toBe('implement');
    expect(removed).toBe(0);

    flow.sandbox.elapse(10 * MINUTE);
    await reconciler.reconcileAll();
    expect(removed).toBe(1);
    expect(await documents().latestBody(KEY, 'stop_cleanup')).toBe('');
    expect((await runs().findRun(KEY))?.status).toBe('stopped');
    await assertInvariants(flow.app);
  });

  it('stores the login of the person whose Stop reached a run that waits on an outage', async () => {
    const run = await save(runs(), KEY, 'implement', 'waiting');
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'the host is down' },
    });
    await storeRun(runs(), run);

    await flow.app.app.get(CommandService).submit('stop', KEY, {}, { actor: 'octocat' });

    const stopped = storedState((await runs().findRun(KEY))!);
    expect(stopped.state).toBe('stopped');
    expect(stopped.reason).toMatchObject({ code: REASON.stopped, by: 'octocat', message: stoppedWords('octocat') });
  });

  it('stores the backlog planner as who stopped a run the planner stopped', async () => {
    const run = await save(runs(), KEY, 'implement', 'waiting');
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: 'the host is down' },
    });
    await storeRun(runs(), run);

    await flow.app.app.get(PlannerRunPort).send({ type: 'stop', run: KEY }, 'ada', 'turn-1-action-0');

    const stopped = storedState((await runs().findRun(KEY))!);
    expect(stopped.state).toBe('stopped');
    expect(stopped.reason).toMatchObject({
      code: REASON.stopped,
      by: BACKLOG_PLANNER_ACTOR,
      message: stoppedWords(BACKLOG_PLANNER_ACTOR),
    });
    expect(stopped.reason?.message).toContain('Stopped by the backlog planner');
  });

  it('holds a stopped subtask against the needs pass, a planner answer, the subtask port and the reconciler', async () => {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(parent, 'subtasks', `${JSON.stringify([task('a')])}\n`);
    await flow.app.pipeline.step('implement', KEY);
    const child = (await runs().findRun(`${KEY}-a`))!;
    await documents().putDocument(child, 'repos', 'demo\n');
    await documents().putDocument(child, 'needs', 'needs:\n- zzz: something\n');
    writeRunState(child, {
      status: 'stopped',
      currentStep: 'implement',
      reason: { code: REASON.stopped, message: STOP_NOTE },
    });
    await storeRun(runs(), child);
    const launched = flow.launched.length;
    jest.spyOn(flow.app.app.get(SubtaskPort), 'askAbout').mockResolvedValue('Build it in this task.');

    await flow.app.pipeline.step('implement', KEY);
    await flow.app.app.get(SubtaskPort).rerun(child, ['Build it in this task.'], { by: 'planner', level: 0 });
    await flow.app.app.get(SubtaskPort).resume(child);
    await flow.tick();
    await flow.app.app.get(Reconciler).reconcileAll();

    const held = (await runs().findRun(`${KEY}-a`))!;
    expect(held.status).toBe('stopped');
    expect(storedState(held).reason?.code).toBe(REASON.stopped);
    expect(flow.launched.slice(launched)).toEqual([]);
    expect(parseSubtasks(await documents().latestBody(KEY, 'subtasks'))).toHaveLength(1);
    await assertInvariants(flow.app);
  });
});
