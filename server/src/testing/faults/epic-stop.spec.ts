import { stoppedWords } from '../../contract/states/state-words';
import 'reflect-metadata';
import { RunQueriesService } from '../../api/run-queries/run-queries.service';
import { RunCommandsService } from '../../api/run-commands/run-commands.service';
import { REASON } from '../../contract/states/run-state';
import { handBackStart } from '../../history/backlog/task-rows';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { createFlowHarness } from '../flow-harness';
import { storeRun } from '../store-run.spec-helpers';
import { epicMerges } from './epic-merge.spec-helpers';
import { assertSettled, settle } from './settle.spec-helpers';

const KEY = 'PROJ-910';
const PARTS = ['a', 'b', 'c'];

describe('a person’s Stop of an epic while its subtasks run', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY, { env: { RUNS_PARALLEL: '4' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => flow.app.app.get(RunRepository);
  const epic = epicMerges(() => flow, KEY);
  const commands = () => flow.app.app.get(RunCommandsService);
  const state = async (key: string) => storedState((await runs().findRun(key))!);
  const actions = async (key: string) => (await flow.app.app.get(RunQueriesService).flow(key)).actions;

  /** The real split parent has started its parts; two of them work and one has not started. */
  async function runningEpic(): Promise<void> {
    await epic.seed(PARTS);
    for (const id of ['a', 'b']) {
      const part = (await runs().findRun(`${KEY}-${id}`))!;
      part.activeAttempt = `attempt-${id}`;
      writeRunState(part, { status: 'running', currentStep: 'implement' });
      await storeRun(runs(), part);
    }
  }

  it('leaves the epic and each part stopped with Resume, and Resume takes them on again', async () => {
    await runningEpic();

    await commands().stop(KEY, 'octocat');
    await settle(flow.app);

    for (const key of [KEY, `${KEY}-a`, `${KEY}-b`]) {
      expect((await state(key)).state).toBe('stopped');
      expect((await state(key)).reason?.code).toBe(REASON.stopped);
      expect((await state(key)).reason?.message).toBe(stoppedWords('octocat'));
      expect((await state(key)).reason?.by).toBe('octocat');
      expect(await actions(key)).toContain('resume');
    }
    expect((await state(`${KEY}-c`)).state).toBe('waiting');
    await assertSettled(flow.app);
    // The Stop halts the start of the part that had not claimed yet, and a start that ends without a claim goes back to
    // the wait it had. The harness's launcher has no drive, so the hand-back the lifecycle makes is made here.
    await handBackStart(
      (key, apply) => runs().change(key, apply),
      (_key, change) => change(),
      `${KEY}-c`,
    );

    await commands().resume(KEY);
    await flow.app.settled();
    await flow.tick();
    await settle(flow.app);

    // The parts the Stop stopped start again. The part that had not started was never stopped, so no Resume takes it; its run never started and no start of it is on its way, so the pass offers it to the keeper and starts it, as it does any running task whose run never started.
    expect((await state(KEY)).state).not.toBe('stopped');
    expect(flow.launched.slice(PARTS.length)).toEqual([`${KEY}-a`, `${KEY}-b`, `${KEY}-c`]);
    await assertSettled(flow.app);
  });
});
