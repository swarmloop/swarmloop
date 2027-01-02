import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/states/run-state';
import { waitsOnMerge } from '../contract/states/waits';
import { actionsFor, NEEDS_PERSON } from '../contract/commands/run-actions';
import { storedState, writeRunState } from '../history/run-state';
import { CommandService } from '../pipeline/commands/command.service';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { PLAN_CHANGE, BlockAgentRunner, DEFAULT_RESEARCH, type ScriptedAnswer } from './result-answer';
import { git, remember } from './runs.spec-helpers';

const KEY = 'PROJ-440';
const GB = 1024 ** 3;

describe('a run that needs a person ends in a state the person clears', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;

  beforeEach(async () => {
    flow = await createFlowHarness(KEY, { realHost: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const find = async () => (await flow.app.app.get(RunRepository).findRun(KEY))!;
  const stateNow = async () => storedState(await find());
  const head = () => git(flow.tree, ['rev-parse', 'HEAD']);

  /** One reconciler pass, the hops it starts, and the invariants. */
  /** The run's work is done and it waits on its merge. */
  async function waitsOnMergeNow(): Promise<boolean> {
    const { state, reason } = await stateNow();
    return waitsOnMerge(state, reason);
  }

  async function tick(): Promise<void> {
    await flow.tick();
    await flow.app.settled();
    await assertInvariants(flow.app);
  }

  /** The run is blocked with `code`, offers exactly the action `NEEDS_PERSON` names, and ticks leave it alone. */
  async function expectBlockedOn(code: string): Promise<string> {
    const { state, reason } = await stateNow();
    expect(state).toBe('waiting');
    expect(reason?.code).toBe(code);
    expect(actionsFor(state, code)).toContain(NEEDS_PERSON[code]);
    await tick();
    expect((await stateNow()).reason?.code).toBe(code);
    return reason?.message ?? '';
  }

  it('PIPELINE_UNFIXED offers Resume, and Resume runs the pipeline again', async () => {
    const run = await flow.begin('pipeline');
    flow.host.ci.pass(head());
    writeRunState(run, {
      status: 'waiting',
      reason: { code: ERROR_CODES.PIPELINE_UNFIXED, message: 'the pipeline is still red after 6 returns' },
    });
    await storeRun(flow.app.app.get(RunRepository), run);
    expect(await expectBlockedOn(ERROR_CODES.PIPELINE_UNFIXED)).toContain('still red');

    await flow.person('resume');
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
  });

  it("SPEND_LIMIT blocks the machine's start, and a person's Resume runs the step past it", async () => {
    await flow.setEnv('MAX_RUN_USD', '25');
    await flow.begin('pipeline', { spentUsd: 30 });
    flow.host.ci.pass(head());

    await flow.app.pipeline.runThrough(KEY, { auto: true, startBy: 'machine' });
    const message = await expectBlockedOn(ERROR_CODES.SPEND_LIMIT);
    expect(message).toContain('spent $30.00 of MAX_RUN_USD $25.00. Resume runs the step past the limit');
    expect(flow.host.ci.reads).toBe(0);

    await flow.person('resume');
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
  });

  it('DISK_LOW blocks the step, waits while the disk stays low, and resumes once when space returns', async () => {
    await flow.begin('pipeline');
    flow.host.ci.pass(head());
    flow.diskFree(GB);

    await flow.app.pipeline.runThrough(KEY);
    await expectBlockedOn(ERROR_CODES.DISK_LOW);
    await tick();
    expect((await stateNow()).state).toBe('waiting');

    flow.diskFree(100 * GB);
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
  });

  it('CI_NOT_RUN: a run the host never starts asks a person, who resumes once it runs', async () => {
    await flow.begin('pipeline');
    flow.host.ci.queued(head());
    flow.host.ci.note('no runner picked the job up');
    flow.fastWaits();

    await flow.app.pipeline.runThrough(KEY);
    // Its planner holds the stop, in the background, and passes it on: the person reads the wait's facts in that line.
    await tick();
    const message = await expectBlockedOn(REASON.passedOn);
    expect(message).toContain('CI host did not start run 9');
    expect(message).toContain(
      'tried: waited 3 minutes for the host to start the run; the host says: no runner picked the job up',
    );

    flow.host.ci.pass(head());
    await flow.person('resume');
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
  });

  it('CI_TIMEOUT: a run that keeps timing out is rerun, then asks a person', async () => {
    await flow.begin('pipeline');
    flow.host.ci.timedOut(head());
    flow.host.ci.note('the runner stopped answering');
    flow.fastWaits();

    await flow.app.pipeline.runThrough(KEY);
    await tick();
    const message = await expectBlockedOn(REASON.passedOn);
    expect(message).toContain('the runner stopped answering');
    expect(message).toContain('job: test');
    expect(message).toContain('tried: 2 reruns of the failed jobs');

    flow.host.ci.pass(head());
    await flow.person('resume');
    await tick();
    expect(await waitsOnMergeNow()).toBe(true);
  });
});

describe('research answers in result blocks', () => {
  const IMPACT_BAD = { impact: [{ capability: 'stop button', file: 'stop.tsx', status: 'maybe' }] };
  const research = (over: Record<string, unknown> = {}) => ({ ...DEFAULT_RESEARCH, ...over });
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;

  async function start(script: ScriptedAnswer[]): Promise<void> {
    blocks = new BlockAgentRunner({ research: script }, { research: DEFAULT_RESEARCH });
    flow = await createFlowHarness(KEY, { blocks });
    const run = await remember(
      flow.app.app.get(RunRepository),
      flow.app.app.get(DocumentRepository),
      KEY,
      'research',
      'waiting',
    );
    await storeRun(flow.app.app.get(RunRepository), run);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const find = async () => (await flow.app.app.get(RunRepository).findRun(KEY))!;
  const researchPrompts = () => blocks.prompts.filter((item) => item.step === 'research');

  it('goes on after one invalid block is fixed by the follow-up', async () => {
    await start([{ block: research(IMPACT_BAD) }, { block: research() }]);

    await flow.app.pipeline.step('research', KEY);
    await flow.app.settled();

    expect(researchPrompts()).toHaveLength(2);
    expect(researchPrompts()[1].prompt).toContain('impact.0.status');
    expect((await find()).currentStep).toBe('plan');
    expect((await stateOf(flow, KEY)).state).not.toBe('failed');
  });

  it('shows the errors of three invalid answers, and a person retry gets past them', async () => {
    await start([{ block: research(IMPACT_BAD) }, { block: research(IMPACT_BAD) }, { block: research(IMPACT_BAD) }]);

    await flow.app.pipeline.step('research', KEY);
    await flow.app.settled();

    const failed = await stateOf(flow, KEY);
    expect(failed.state).toBe('failed');
    expect(failed.failure?.line).toBeTruthy();
    expect(await flow.app.app.get(DocumentRepository).latestBody(KEY, 'error')).toContain('impact.0.status');
    expect((await find()).currentStep).toBe('research');

    await flow.person('resume');

    await expectReady(flow);
  });

  it('waits on research questions, takes the answers of a person and goes on', async () => {
    await start([{ block: research({ questions: ['Which field is optional?'] }) }]);

    await flow.app.pipeline.step('research', KEY);
    await flow.app.settled();
    expect((await stateOf(flow, KEY)).items.map((item) => item.id)).toEqual(['Which field is optional?']);
    expect((await find()).currentStep).toBe('research');

    await flow.app.app.get(CommandService).submit('answer', KEY, {
      answers: [{ kind: 'question', id: 'Which field is optional?', body: 'the column' }],
      source: 'person',
    });
    await flow.app.settled();

    expect(researchPrompts()).toHaveLength(2);
    expect(researchPrompts()[1].prompt).toContain('the column');
    await expectReady(flow);
  });
});

describe('plan answers in result blocks', () => {
  const QUESTION = 'This change makes the stop button unreachable. Is that intended?';
  const PLAN = {
    summary: ['one run'],
    plan: ['add the field - files: a.ts - proof: a.spec.ts'],
    change: PLAN_CHANGE,
  };
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let blocks: BlockAgentRunner;

  async function start(script: ScriptedAnswer[]): Promise<void> {
    blocks = new BlockAgentRunner({ plan: script });
    flow = await createFlowHarness(KEY, { blocks });
    await remember(flow.app.app.get(RunRepository), flow.app.app.get(DocumentRepository), KEY, 'plan', 'waiting');
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const planPrompts = () => blocks.prompts.filter((item) => item.step === 'plan');
  const documents = () => flow.app.app.get(DocumentRepository);

  it('waits on plan questions, takes the answers of a person and goes on', async () => {
    await start([{ block: { summary: ['stopped'], questions: [QUESTION], change: PLAN_CHANGE } }, { block: PLAN }]);

    await flow.app.pipeline.step('plan', KEY);
    await flow.app.settled();

    const asking = await stateOf(flow, KEY);
    expect(asking.items.map((item) => item.id)).toEqual([QUESTION]);
    expect(await documents().latestBody(KEY, 'questions')).toBe(`- ${QUESTION}\n`);
    expect(await documents().latestBody(KEY, 'plan_result')).toContain('"questions":["This change makes');

    await flow.app.app.get(CommandService).submit('answer', KEY, {
      answers: [{ kind: 'question', id: QUESTION, body: 'yes, remove it' }],
      source: 'person',
    });
    await flow.app.settled();

    expect(planPrompts()).toHaveLength(2);
    expect(planPrompts()[1].prompt).toContain('yes, remove it');
    await expectReady(flow);
    expect(await documents().latestBody(KEY, 'plan_result')).toContain('"plan":["add the field');
  });

  it('replays from plan with new instructions and plans again', async () => {
    await start([
      { block: PLAN },
      {
        block: { summary: ['again'], plan: ['use a column - files: b.ts - proof: b.spec.ts'], change: PLAN_CHANGE },
      },
    ]);
    await flow.app.pipeline.step('plan', KEY);
    await flow.app.settled();
    await flow.person('resume');
    await expectReady(flow);

    await flow.app.app.get(CommandService).submit('replay', KEY, { step: 'plan', prompt: 'store it in a column' });
    await flow.app.settled();

    expect(planPrompts()).toHaveLength(2);
    expect(planPrompts()[1].prompt).toContain('store it in a column');
    const run = (await flow.app.app.get(RunRepository).findRun(KEY))!;
    expect(run.currentStep).toBe('done');
    const plan = JSON.parse((await documents().latestBody(KEY, 'requirements')) ?? '{}').plan;
    expect(plan.items).toEqual(['use a column - files: b.ts - proof: b.spec.ts']);
    expect(plan.decision).toBe('approve');
  });
});

/** The run's work is done and it waits on its merge. */
async function expectReady(flow: Awaited<ReturnType<typeof createFlowHarness>>): Promise<void> {
  const { state, stateReason } = await stateOf(flow, KEY);
  expect(waitsOnMerge(state, stateReason)).toBe(true);
}

/** What the run view shows of the run: its state, the visible reason and the open items. */
function stateOf(flow: Awaited<ReturnType<typeof createFlowHarness>>, key: string) {
  return flow.app.app.get(RunQueriesService).flow(key);
}
