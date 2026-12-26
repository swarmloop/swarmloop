import 'reflect-metadata';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { NEEDS_ANSWERS, REASON } from '../../contract/states/run-state';
import { heldByPlanner, waitsForYou } from '../../contract/states/waits';
import type { RunEntity } from '../../history/entities';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { CommandRepository } from '../../history/commands/command.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { parseSubtasks } from '../../contract/steps/subtask';
import { planFields, withPlan } from '../../steps/plan/record';
import { FAKE_MODEL_KEY } from '../env.spec-helpers';
import { createFlowHarness } from '../flow-harness';
import { storeRun } from '../store-run.spec-helpers';
import { BlockAgentRunner, type ScriptedAnswer } from '../result-answer';
import { git } from '../runs.spec-helpers';
import { epicMerges } from './epic-merge.spec-helpers';
import {
  CAUSES,
  needsYouOf,
  passOnAct,
  replayAct,
  resumeAct,
  skipAct,
  stopEntries,
  wakeHolder,
  type StopCause,
} from './held-stops.spec-helpers';
import { assertSettled, settle } from './settle.spec-helpers';
import { bootPictureFlow, planOf, turnOf } from '../picture-flow.spec-helpers';

const KEY = 'PROJ-930';
const HOME = { html: '<html><body>Home</body></html>' };
const PASS_ON = 'Tried a resume; it fails the same way.';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

/** The stored state of the run `key`. */
async function stateOf(flow: Flow, key = KEY) {
  return storedState((await flow.app.app.get(RunRepository).findRun(key))!);
}

/** Approves the plan of the run `key`, which the cause left unapproved. */
async function approvePlan(flow: Flow, key = KEY): Promise<void> {
  const runs = flow.app.app.get(RunRepository);
  const documents = flow.app.app.get(DocumentRepository);
  const run = (await runs.findRun(key))!;
  const body = (await documents.latestBody(key, 'requirements')) ?? '';
  const plan = { ...planFields(['add the field']), decision: 'approve' as const };
  await documents.putDocument(run, 'requirements', withPlan(body, plan));
}

/** The free run with its cause reproduced, and its planner's answers to the held run given in `plan`. */
async function failedFreeRun(cause: StopCause, plan: ScriptedAnswer[] = []): Promise<Flow> {
  const flow = await createFlowHarness(KEY, { ...cause.options, blocks: new BlockAgentRunner({ plan }) });
  await cause.reproduce(flow, KEY);
  return flow;
}

describe('a stop of a free run', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(CAUSES.map((cause) => [cause.name, cause] as const))(
    '%s: its own planner holds the failed run and passes it on, and only then a person is asked',
    async (_name, cause) => {
      const flow = await failedFreeRun(cause, [passOnAct(PASS_ON)]);
      expect((await stateOf(flow)).state).toBe('failed');
      expect(await needsYouOf(flow.app, KEY)).toBe(false);

      await wakeHolder(flow.app, KEY);

      const { state, reason } = await stateOf(flow);
      expect(state).toBe('waiting');
      expect(reason).toMatchObject({ code: REASON.passedOn, message: PASS_ON });
      const stops = await stopEntries(flow.app, KEY);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ role: 'planner', link: KEY, state: 'taken' });
      expect(stops[0].text).toContain(cause.text);
      expect(stops[0].text).not.toContain('Resume');
      expect(await needsYouOf(flow.app, KEY)).toBe(true);
      await wakeHolder(flow.app, KEY);
      expect(await stopEntries(flow.app, KEY)).toHaveLength(1);
      await assertSettled(flow.app);
    },
  );

  it('a plan that is not approved: the planner resumes the run once the plan is approved', async () => {
    const flow = await failedFreeRun(CAUSES[0], [resumeAct('Plan fixed.')]);
    await approvePlan(flow);

    await wakeHolder(flow.app, KEY);

    expect((await stopEntries(flow.app, KEY)).map((entry) => entry.state)).toEqual(['taken']);
    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    const commands = await flow.app.app.get(CommandRepository).listForRun(run.id);
    expect(commands.map((command) => command.type)).toContain('resume');
    expect((await stateOf(flow)).state).not.toBe('failed');
    expect(await needsYouOf(flow.app, KEY)).toBe(false);
  });

  it('a free run that fails, is resumed, and fails again before any visit gets a stop for each end', async () => {
    const cause = CAUSES[0];
    const flow = await failedFreeRun(cause, [resumeAct('Plan fixed.')]);
    await wakeHolder(flow.app, KEY);

    flow.app.clock.advance(1_000);
    await cause.reproduce(flow, KEY);
    await wakeHolder(flow.app, KEY);
    const stops = await stopEntries(flow.app, KEY);
    expect(stops).toHaveLength(2);
    expect(stops[0].key).not.toBe(stops[1].key);

    await wakeHolder(flow.app, KEY);
    expect(await stopEntries(flow.app, KEY)).toHaveLength(2);
  });
});

describe('a stop of a backlog task', () => {
  const OWNER = 'owner';
  const BACKLOG = 'shop';
  const TASK = {
    id: 'a',
    title: 'Task a',
    description: 'Do a.',
    repositories: ['demo'],
    files: ['src/a.ts'],
    proof: ['a.spec.ts'],
    milestone: 1,
    covers: ['M1.R1'],
    depends: [] as string[],
  };
  const INSTRUCTION = 'Plan fixed, implement again.';
  let flow: Flow;
  /** The answer of the next backlog planner turn, set by a test once the task's run exists; the default turn answers nothing. */
  let turn: ScriptedAnswer | undefined;

  beforeEach(async () => {
    const blocks = new BlockAgentRunner();
    const answer = blocks.run.bind(blocks);
    blocks.run = (input) => {
      if (input.step !== 'backlog-plan' || turn === undefined) return answer(input);
      const next = turn;
      turn = undefined;
      return new BlockAgentRunner({ 'backlog-plan': [next] }).run(input);
    };
    flow = await createFlowHarness(KEY, { env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY }, blocks });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const backlogs = () => flow.app.app.get(BacklogRepository);
  const runs = () => flow.app.app.get(RunRepository);

  /** The task's run, started by the scheduler and brought to failed at implement, with its plan not approved. */
  async function failedTaskRun(): Promise<RunEntity> {
    const { actions, scheduler } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addRequirements(OWNER, BACKLOG, 1, { texts: ['Orders can be placed'] });
    await actions.addTasks(OWNER, BACKLOG, [TASK]);
    await actions.runMilestone(OWNER, BACKLOG, 1);
    await scheduler.tick();
    await flow.app.settled();
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;
    const run = (await runs().findRun((await backlogs().tasks(id))[0].runKey as string))!;
    writeRunState(run, { status: 'waiting', currentStep: 'implement' });
    await storeRun(runs(), run);
    await putPlan(run, null);
    await flow.app.pipeline.step('implement', run.key);
    return (await runs().findRun(run.key))!;
  }

  /** The task's requirements with its plan, approved or not. */
  async function putPlan(run: RunEntity, decision: 'approve' | null): Promise<void> {
    const body = JSON.stringify({ prompt: 'Orders can be placed\n' });
    await flow.app.app
      .get(DocumentRepository)
      .putDocument(run, 'requirements', withPlan(body, { ...planFields(['add the field']), decision }));
  }

  it('the backlog planner is told of the run once, and the run keeps no stop of its own', async () => {
    const run = await failedTaskRun();
    expect(storedState(run).state).toBe('failed');

    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    const events = (await backlogs().events((await backlogs().findBacklog(BACKLOG))!.id as number, 100)).filter(
      (event) => event.kind === 'run-needs-person' && event.facts.runKey === run.key,
    );
    expect(events).toHaveLength(1);
    expect(await stopEntries(flow.app, run.key)).toEqual([]);
    expect(await needsYouOf(flow.app, run.key)).toBe(false);
  });

  it('the backlog planner replays the run, and the run is no longer failed', async () => {
    const run = await failedTaskRun();
    turn = {
      block: {
        say: 'The plan is approved now; I replay implement.',
        actions: [
          {
            action: 'replay',
            run: run.key,
            step: 'implement',
            instruction: INSTRUCTION,
            reason: 'the plan was not approved',
          },
        ],
      },
    };
    await putPlan(run, 'approve');

    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    const commands = await flow.app.app.get(CommandRepository).listForRun(run.id);
    expect(commands.map((command) => command.type)).toContain('replay');
    expect(storedState((await runs().findRun(run.key))!).state).not.toBe('failed');
    expect(await needsYouOf(flow.app, run.key)).toBe(false);
  });
});

describe("a stop of a part, from the failed step to the epic planner's act", () => {
  /** The part whose step fails. Part a is merged before, so the epic has work to deliver when the part is skipped. */
  const PART = `${KEY}-b`;
  const INSTRUCTION = 'Build it with the approved plan.';
  const LINE = 'The plan stays unapproved; a person decides.';

  interface PartCase {
    name: string;
    /** Whether the person's plan is approved before the planner acts. */
    approve: boolean;
    answer: ScriptedAnswer;
    /** Whether the act passes the part on to a person: only a pass-on does. */
    asksPerson: boolean;
    /** What the act did, after the stop was taken; `started` is the part's launches since the stop. */
    check(flow: Flow, started: string[]): Promise<void>;
  }

  const CASES: PartCase[] = [
    {
      name: 'resume',
      approve: true,
      answer: resumeAct('Plan fixed.'),
      asksPerson: false,
      async check(flow, started) {
        const part = (await flow.app.app.get(RunRepository).findRun(PART))!;
        const commands = await flow.app.app.get(CommandRepository).listForRun(part.id);
        expect(commands.map((command) => command.type)).toContain('resume');
        expect(started).toContain(PART);
      },
    },
    {
      name: 'replay with an instruction',
      approve: true,
      answer: replayAct('implement', INSTRUCTION),
      asksPerson: false,
      async check(flow, started) {
        const part = (await flow.app.app.get(RunRepository).findRun(PART))!;
        const replays = (await flow.app.app.get(CommandRepository).listForRun(part.id)).filter(
          (command) => command.type === 'replay',
        );
        expect(replays).toHaveLength(1);
        expect(replays[0].payload).toContain(INSTRUCTION);
        expect(started).toContain(PART);
      },
    },
    {
      name: 'skip with the part task id',
      approve: false,
      answer: skipAct('b'),
      asksPerson: false,
      async check(flow) {
        const subtasks = await flow.app.app.get(DocumentRepository).latestBody(KEY, 'subtasks');
        expect(parseSubtasks(subtasks).map((item) => [item.id, item.status])).toEqual([
          ['a', 'merged'],
          ['b', 'skipped'],
          ['c', 'running'],
        ]);
        // The epic goes on with its other part: it no longer waits on the held one.
        const epicRun = (await flow.app.app.get(RunRepository).findRun(KEY))!;
        expect(storedState(epicRun).reason?.code).toBe(ERROR_CODES.SUBTASKS_RUNNING);
      },
    },
    {
      name: 'pass-on with its reason',
      approve: false,
      answer: passOnAct(LINE),
      asksPerson: true,
      async check(flow, started) {
        const part = (await flow.app.app.get(RunRepository).findRun(PART))!;
        expect(storedState(part)).toMatchObject({ state: 'waiting', reason: { code: REASON.passedOn, message: LINE } });
        expect(started).not.toContain(PART);
      },
    },
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The epic with its one part started by its own step, and the part's plan not approved: its step fails by the real code. */
  async function failedPart(answer: ScriptedAnswer): Promise<Flow> {
    const flow = await createFlowHarness(KEY, {
      realHost: true,
      taskWorktrees: true,
      env: { RUNS_PARALLEL: '4' },
      blocks: new BlockAgentRunner({ plan: [answer] }),
    });
    const epic = epicMerges(() => flow, KEY);
    await epic.seed(['a', 'b', 'c']);
    await epic.deliver('a');
    const runs = flow.app.app.get(RunRepository);
    const documents = flow.app.app.get(DocumentRepository);
    const part = (await runs.findRun(PART))!;
    const plan = planFields(['add the field']);
    await documents.putDocument(part, 'requirements', withPlan(JSON.stringify({ prompt: 'Ship the field\n' }), plan));
    await documents.putDocument(part, 'repos', 'demo\n');
    writeRunState(part, { status: 'waiting', currentStep: 'implement' });
    await storeRun(runs, part);
    await flow.app.pipeline.step('implement', PART);
    return flow;
  }

  it.each(CASES.map((item) => [item.name, item] as const))(
    '%s: the stop reaches the epic once, the planner acts on the part, and the part goes on or waits as the act says',
    async (_name, item) => {
      const flow = await failedPart(item.answer);
      const failed = await stateOf(flow, PART);
      expect(heldByPlanner(failed.state, failed.reason)).toBe(true);
      expect(waitsForYou(failed.state, failed.reason)).toBe(false);
      if (item.approve) await approvePlan(flow, PART);
      const launches = flow.launched.length;

      await wakeHolder(flow.app, PART);
      await flow.app.pipeline.step('implement', KEY);
      await settle(flow.app);

      const stops = (await stopEntries(flow.app, KEY)).filter((entry) => entry.link === PART);
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({ key: expect.stringMatching(new RegExp(`^stop:${PART}:`)), state: 'taken' });
      expect(await stopEntries(flow.app, PART)).toEqual([]);
      const acted = await stateOf(flow, PART);
      expect(waitsForYou(acted.state, acted.reason)).toBe(item.asksPerson);
      await wakeHolder(flow.app, PART);
      expect((await stopEntries(flow.app, KEY)).filter((entry) => entry.link === PART)).toHaveLength(1);
      // The harness holds a part's start: its drive runs here, as the start would run it.
      const started = flow.launched.slice(launches);
      if (started.includes(PART)) await flow.app.pipeline.step('implement', PART);
      await settle(flow.app);
      await item.check(flow, started);
      await assertSettled(flow.app);
    },
  );
});

describe('a stop that a person keeps', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Nothing holds the run for a planner: no stop entry is written in any chat of the run, and the run needs the person. */
  async function expectPersonsStop(flow: Flow, key: string, code: string): Promise<void> {
    const { state, reason } = await stateOf(flow, key);
    expect(state).toBe('waiting');
    expect(reason?.code).toBe(code);
    await wakeHolder(flow.app, key);
    expect(await stopEntries(flow.app, key)).toEqual([]);
    expect(await needsYouOf(flow.app, key)).toBe(true);
    await assertSettled(flow.app);
  }

  it('PIPELINE_UNFIXED waits for the person, with no planner stop', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    const run = await flow.begin('pipeline');
    flow.host.ci.pass(git(flow.tree, ['rev-parse', 'HEAD']));
    // The drive that held the run has ended, so no owner claims it.
    run.ownerInstance = null;
    run.activeAttempt = null;
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.PIPELINE_UNFIXED, message: 'the pipeline is still red after 6 returns' },
    });
    await storeRun(flow.app.app.get(RunRepository), run);

    await expectPersonsStop(flow, KEY, ERROR_CODES.PIPELINE_UNFIXED);
  });

  it('SPEND_LIMIT waits for the person, with no planner stop', async () => {
    const flow = await createFlowHarness(KEY, { realHost: true });
    await flow.setEnv('MAX_RUN_USD', '25');
    await flow.begin('pipeline', { spentUsd: 30 });
    flow.host.ci.pass(git(flow.tree, ['rev-parse', 'HEAD']));
    await flow.app.pipeline.runThrough(KEY, { auto: true, startBy: 'machine' });

    await expectPersonsStop(flow, KEY, ERROR_CODES.SPEND_LIMIT);
  });

  it('a picture OK with person approval waits for the person once the planner passed the question on', async () => {
    const pass = turnOf('Passing it on.');
    const world = await bootPictureFlow(KEY, 'person', { plan: [planOf(HOME)], planner: [pass] });
    const run = (await world.start(['a'])).a;
    await world.plan(run);
    const item = (await world.items(run)).at(-1)!;
    pass.block.actions.push({
      action: 'passQuestion',
      run,
      question: item.id,
      reason: `Please look at the picture of ${run}.`,
    });
    await world.plannerPass();

    await expectPersonsStop(world.flow, run, NEEDS_ANSWERS);
  });
});
