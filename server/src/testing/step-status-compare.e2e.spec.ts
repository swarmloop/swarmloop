import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { REVIEW_STEPS } from '../contract/steps/steps';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { StepStatuses } from '../history/step-status';
import { AgentDoor } from '../steps/shared/agent-start/agent-door';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { settle } from './faults/settle.spec-helpers';
import { BlockAgentRunner, reviewLog, type ScriptedAnswer } from './result-answer';
import { remember } from './runs.spec-helpers';
import {
  classified,
  compareAt,
  compareHeldRound,
  holdEnds,
  readToday,
  ROUND_REVIEWERS,
  type Event,
  type Flow,
} from './step-status-compare.spec-helpers';
import {
  answer,
  asks,
  done,
  firstPlan,
  checkAnswers,
  met,
  metAgain,
  passes,
  returns,
  stepsHaveOwnInstants,
  untilVisitsStored,
  watchLaunches,
} from './step-status-compare-scripts.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import type { FakeAgentInput, FakeAgentRunner } from './test-app';

/**
 * TEMPORARY: switch-server deletes this spec. It reads the same runs the old way, through the run page's own routes, and
 * the new way, through history/step-status.ts and api/run-view/stored-status.ts, and lists every difference. A difference
 * is allowed only when a Behavior change sentence names it; each scenario asserts its exact list of differences.
 */

const KEY = 'PROJ-880';
/** The bar of a run whose round is running, as today's page counts it, and as the stored words count it. */
const BAR_RUNNING =
  'bar {"done":9,"running":1,"waiting":3,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}';

/** The visit words of one step that read running on the stored side of an event. */
function runningVisits(event: Event, step: string): string[] {
  return (event.shown.visits.get(step) ?? []).filter((word) => word === 'running');
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * The agent processes of a review round held open, as the round of review-chips.e2e.spec.ts holds it: each reviewer
 * writes its log, the first one ends, and the others stay open until `release`.
 */
class HeldRound implements FakeAgentRunner {
  readonly steps: string[] = [];
  private open = 0;
  private readonly ends: (() => void)[] = [];

  /** The reviewers that hold their launch open. */
  get held(): number {
    return this.open;
  }

  async run(step: string, input: FakeAgentInput): Promise<undefined> {
    this.steps.push(step);
    if (!REVIEW_STEPS.includes(step)) return undefined;
    mkdirSync(dirname(input.outputFile), { recursive: true });
    writeFileSync(input.outputFile, reviewLog('ok', 'notes', step));
    if (step !== REVIEW_STEPS[0]) {
      this.open += 1;
      await new Promise<void>((end) => this.ends.push(end));
    }
    return undefined;
  }

  release(): void {
    this.ends.splice(0).forEach((end) => end());
  }
}

describe('stored step statuses against what the run page shows today', () => {
  let flow: Flow | undefined;
  let blocks: BlockAgentRunner;
  let refused: string[] = [];

  afterEach(async () => {
    expect(refused).toEqual([]);
    jest.restoreAllMocks();
    await flow?.close();
    flow = undefined;
  });

  /** A run at plan with its requirements stored, with the scripts of each agent step. */
  async function start(scripts: Record<string, ScriptedAnswer[]>, env: Record<string, string> = {}): Promise<Flow> {
    blocks = new BlockAgentRunner({
      ...scripts,
      plan: [firstPlan, ...(scripts.plan ?? [])],
      implement: scripts.implement ?? [done, done],
    });
    refused = checkAnswers(blocks);
    flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realReview: true,
      implementCommits: true,
      env,
    });
    stepsHaveOwnInstants(flow, blocks);
    const documents = flow.app.app.get(DocumentRepository);
    const run = await remember(flow.app.app.get(RunRepository), documents, KEY, 'plan', 'waiting');
    await documents.putDocument(run, 'requirement_list', '[{"id":"R1","text":"ship the field"}]\n');
    mkdirSync(join(flow.app.root, 'worktrees', KEY, 'demo'), { recursive: true });
    return flow;
  }

  /** Drives the run with every reviewer held, compares the held round, then lets the run finish. */
  function driveHeld(harness: Flow, events: Event[], secondRound = false): Promise<void> {
    const gate = holdEnds(blocks, ROUND_REVIEWERS, harness);
    watchLaunches(harness, blocks, KEY, events, ROUND_REVIEWERS);
    return compareHeldRound(
      harness,
      KEY,
      gate,
      harness.app.pipeline.runThrough(KEY, { auto: true }),
      events,
      'round held',
      secondRound,
    );
  }

  it('a clean run to done: the board, visit words and bar agree with the stored rows at each launch and at the end', async () => {
    const harness = await start({
      'code-review-requirements': [met],
      'code-review-code': [passes],
      'code-review-behavior': [passes],
    });
    const events: Event[] = [];
    await driveHeld(harness, events);
    events.push(await compareAt(harness, KEY, 'end'));

    expect(events.at(-1)?.shown.status).toBe('done');
    // The round is compared with every reviewer held; the only difference from today is the named one.
    expect(classified(events)).toEqual([`round held | barFromStatuses | ${BAR_RUNNING}`]);
  });

  it('a review return: the returned reviewer and its visit agree with the stored rows, with only the named differences', async () => {
    const harness = await start({
      'code-review-requirements': [returns, metAgain],
      'code-review-code': [passes, passes],
      'code-review-behavior': [passes, passes],
      plan: [answer('holds', 'The finding holds.')],
    });
    const events: Event[] = [];
    await driveHeld(harness, events, true);
    events.push(await compareAt(harness, KEY, 'end'));

    // The return sent the run back: implement ran again, and the reviewer ends done after its second round.
    expect(blocks.steps.filter((step) => step === 'implement')).toHaveLength(2);
    expect(events.at(-1)?.shown.board.get('code-review-requirements')).toBe('done');
    expect(classified(events)).toEqual([
      'launch implement | barFromStatuses | bar {"done":6,"running":1,"waiting":6,"blocked":0} -> {"done":8,"running":1,"waiting":4,"blocked":0}',
      'launch implement-improve | barFromStatuses | bar {"done":7,"running":1,"waiting":5,"blocked":0} -> {"done":8,"running":1,"waiting":4,"blocked":0}',
      `round held again | barFromStatuses | ${BAR_RUNNING}`,
      `round held | barFromStatuses | ${BAR_RUNNING}`,
    ]);
  });

  it.each(['first', 'last'] as const)(
    'a reviewer that asks, and the planner answers, when the asker ends %s: the question reads as the run page shows it at each event',
    async (order) => {
      const harness = await start({
        'code-review-requirements': [asks('The field is missing.', 'Is the field part of this change?'), metAgain],
        'code-review-code': [passes, passes],
        'code-review-behavior': [passes, passes],
        plan: [answer('holds', 'The field is part of it.')],
      });
      const events: Event[] = [];
      const gate = holdEnds(blocks, ROUND_REVIEWERS, harness);
      watchLaunches(harness, blocks, KEY, events, ROUND_REVIEWERS);
      const drive = harness.app.pipeline.runThrough(KEY, { auto: true });
      await gate.untilParked(ROUND_REVIEWERS);
      events.push(await compareAt(harness, KEY, 'all ends held'));
      if (order === 'first') {
        await gate.end('code-review-requirements');
        await untilVisitsStored(harness, KEY, ['code-review-requirements']);
        events.push(await compareAt(harness, KEY, 'asker ended, others held'));
      } else {
        await gate.end('code-review-code');
        await gate.end('code-review-behavior');
        events.push(await compareAt(harness, KEY, 'others ended, asker held'));
      }
      // The first round ends, the planner answers, and the asker's second round is held before it ends too.
      await gate.endAll();
      const stored = Promise.race([
        gate.untilVisitsStoredInOrder(ROUND_REVIEWERS).then(() => true),
        drive.then(() => false),
      ]);
      expect(await stored).toBe(true);
      // The answer reopens the whole round: every reviewer parks again before the comparison.
      const parked = await Promise.race([gate.untilParked(ROUND_REVIEWERS).then(() => true), drive.then(() => false)]);
      expect(parked).toBe(true);
      events.push(await compareAt(harness, KEY, 'second round held'));
      gate.disarm();
      await drive;
      events.push(await compareAt(harness, KEY, 'end'));

      expect(events.at(-1)?.shown.status).toBe('done');
      // Both orders end the same way; the comparison while the round is held adds one bar line of its own.
      const bar = (from: string, to: string) => `bar ${from} -> ${to}`;
      const held = order === 'first' ? 'asker ended, others held' : 'others ended, asker held';
      const running = '{"done":9,"running":1,"waiting":3,"blocked":0}';
      const idle = '{"done":9,"running":0,"waiting":4,"blocked":0}';
      expect(classified(events)).toEqual(
        [
          `all ends held | barFromStatuses | ${bar(running, idle)}`,
          `${held} | barFromStatuses | ${bar(running, idle)}`,
          `second round held | barFromStatuses | ${bar(running, idle)}`,
          'second round held | waitedReadsWaited | visit code-review returned -> waiting',
          'end | waitedReadsWaited | visit code-review returned -> waiting',
          'launch code-review-report | waitedReadsWaited | visit code-review returned -> waiting',
          `launch implement | barFromStatuses | ${bar('{"done":6,"running":1,"waiting":6,"blocked":0}', '{"done":8,"running":1,"waiting":4,"blocked":0}')}`,
          'launch implement | waitedReadsWaited | visit code-review returned -> waiting',
          `launch implement-improve | barFromStatuses | ${bar('{"done":7,"running":1,"waiting":5,"blocked":0}', '{"done":8,"running":1,"waiting":4,"blocked":0}')}`,
          'launch implement-improve | waitedReadsWaited | visit code-review returned -> waiting',
          `launch plan | barFromStatuses | ${bar(running, idle)}`,
          'launch plan | plannerTurnKeepsStored | board code-review preparing -> waiting',
          'launch plan | plannerTurnKeepsStored | board code-review-behavior preparing -> done',
          'launch plan | plannerTurnKeepsStored | board code-review-code preparing -> done',
          'launch plan | plannerTurnKeepsStored | board code-review-requirements preparing -> returned',
          'launch plan | plannerTurnKeepsStored | panel heading preparing -> waiting',
          'launch plan | waitedReadsWaited | visit code-review returned -> waiting',
        ].sort(),
      );
    },
  );

  it('a provider limit: the run waits for the limit, and the board and visits agree with the stored rows', async () => {
    const harness = await start({
      implement: [{ limit: { window: 'five_hour', resetsAt: '2027-01-01T10:00:00Z' } }, done],
    });
    const events: Event[] = [];
    watchLaunches(harness, blocks, KEY, events);
    await harness.app.pipeline.runThrough(KEY, { auto: true });
    events.push(await compareAt(harness, KEY, 'waiting for the limit'));

    expect(classified(events)).toEqual([]);
  });

  it('a failed step: the failed visit and the board agree with the stored rows', async () => {
    const harness = await start({ implement: [done] });
    // The first implement launch throws, as an agent that could not be run does: the step ends failed.
    const launch = blocks.run.bind(blocks);
    let thrown = false;
    blocks.run = async (input) => {
      if (input.step === 'implement' && !thrown) {
        thrown = true;
        throw new Error('the agent process could not be started');
      }
      return launch(input);
    };
    const events: Event[] = [];
    await driveHeld(harness, events);
    events.push(await compareAt(harness, KEY, 'after the failed step'));

    // The failed visit is stored and the retry that followed is done; the comparison shows the same words on both sides.
    expect(events.at(-1)?.shown.visits.get('implement')).toEqual(['failed', 'done']);
    expect(classified(events)).toEqual([`round held | barFromStatuses | ${BAR_RUNNING}`]);
  });

  it('a Stop and a Resume: each reads as the run page shows it, and the stored rows agree', async () => {
    const harness = await start({
      implement: [{ limit: { window: 'five_hour', resetsAt: '2027-01-01T10:00:00Z' } }, done],
    });
    const events: Event[] = [];
    watchLaunches(harness, blocks, KEY, events);
    await harness.app.pipeline.runThrough(KEY, { auto: true });
    await harness.app.app.get(CommandService).submit('stop', KEY, {});
    await harness.settle();
    events.push(await compareAt(harness, KEY, 'stopped'));
    await harness.person('resume');
    events.push(await compareAt(harness, KEY, 'resumed'));

    // The limit visit waited, and the page read it as done once the run was no longer waiting on it.
    expect(classified(events)).toEqual([
      'launch implement | waitedReadsWaited | visit implement done -> waiting',
      'resumed | waitedReadsWaited | visit implement done -> waiting',
      'stopped | waitedReadsWaited | visit implement done -> waiting',
    ]);
  });

  it('a refused start: the door refuses the round over the spend limit, and the run stays as it was', async () => {
    const harness = await start({ 'code-review-requirements': [passes] }, { MAX_RUN_USD: '1' });
    const door = harness.app.app.get(AgentDoor);
    const admit = door.admitRound.bind(door);
    const events: Event[] = [];
    // The spend goes over the limit just before the round asks the door, so the real door refuses the round's one start.
    // No comparison runs inside the door call: the round's rows are written after it, so that instant is not a settled state.
    jest.spyOn(door, 'admitRound').mockImplementation(async (run, step, by) => {
      await seedCall(harness.app.app.get(AgentCallRepository), {
        runKey: KEY,
        step: 'code-review-requirements',
        usd: 2,
      });
      return admit(run, step, by);
    });
    watchLaunches(harness, blocks, KEY, events);
    await harness.app.pipeline.runThrough(KEY, { auto: true });
    await settle(harness.app);
    events.push(await compareAt(harness, KEY, 'refused'));

    // The door refused before any reviewer launched: no review step reached the block runner.
    expect(blocks.steps.filter((step) => step.startsWith('code-review'))).toEqual([]);
    expect((await harness.app.app.get(RunRepository).findRun(KEY))?.status).toBe('waiting');
    expect(classified(events)).toEqual([]);
  });

  it('a restart that cuts a step: the cut visit reads interrupted, and the board and visits agree with the stored rows', async () => {
    const harness = await start({});
    let held = false;
    const launch = blocks.run.bind(blocks);
    let reachedRelaunch!: () => void;
    const relaunched = new Promise<void>((resolve) => (reachedRelaunch = resolve));
    let releaseRelaunch!: () => void;
    const relaunchHeld = new Promise<void>((resolve) => (releaseRelaunch = resolve));
    blocks.run = async (input) => {
      // The first implement launch never ends: the server stops while the agent runs. The launch the server starts again
      // after the restart is held too, so the comparison sees the run while its visit is live on both sides.
      if (input.step === 'implement') {
        if (held) {
          reachedRelaunch();
          await relaunchHeld;
          return launch(input);
        }
        held = true;
        await new Promise<void>(() => undefined);
      }
      return launch(input);
    };
    const events: Event[] = [];
    watchLaunches(harness, blocks, KEY, events);
    const running = harness.app.pipeline.runThrough(KEY, { auto: true });
    running.catch(() => undefined);
    while (!held) await flush();
    await harness.restart();
    // The server starts the cut step again by itself in a pass of its own: wait for that launch, not for a claim.
    await relaunched;
    events.push(await compareAt(harness, KEY, 'restarted'));

    expect(events.at(-1)?.shown.visits.get('implement')).toContain('interrupted');
    expect(classified(events)).toEqual([]);
    releaseRelaunch();
    await harness.app.settled();
  });

  /** A run at code-review with the given scripts, booted as the door spec boots a review round. */
  async function reviewRun(scripts: Record<string, ScriptedAnswer[]>, env: Record<string, string> = {}): Promise<Flow> {
    blocks = new BlockAgentRunner(scripts);
    refused = checkAnswers(blocks);
    flow = await createFlowHarness(KEY, { blocks, realImplement: 'all', realReview: true, realHost: true, env });
    flow.fastWaits();
    const run = await flow.begin('merge-request');
    run.currentStep = 'code-review';
    await storeRun(flow.app.app.get(RunRepository), run);
    return flow;
  }

  /** Compares the run once the round is written and before any reviewer starts: the board as the round opens it. */
  function compareWhenRoundOpens(harness: Flow, events: Event[]): void {
    const prototype = StepStatuses.prototype as unknown as {
      openRound: (
        this: StepStatuses,
        ...args: Parameters<StepStatuses['openRound']>
      ) => ReturnType<StepStatuses['openRound']>;
    };
    const open = prototype.openRound;
    jest.spyOn(prototype, 'openRound').mockImplementation(async function (
      this: StepStatuses,
      ...args: Parameters<StepStatuses['openRound']>
    ) {
      const result = await open.apply(this, args);
      events.push(await compareAt(harness, KEY, 'round opened'));
      return result;
    });
  }

  it('a review round: as it opens, at each reviewer launch and at the report launch, the board and visits agree with the stored rows', async () => {
    const harness = await reviewRun({
      'code-review-requirements': [passes],
      'code-review-code': [passes],
      'code-review-behavior': [passes],
    });
    const events: Event[] = [];
    compareWhenRoundOpens(harness, events);
    const gate = holdEnds(blocks, ROUND_REVIEWERS);
    watchLaunches(harness, blocks, KEY, events, ROUND_REVIEWERS);
    const round = harness.app.pipeline.step('code-review', KEY, { auto: true, startBy: 'machine' });
    await compareHeldRound(harness, KEY, gate, round, events, 'round held');
    events.push(await compareAt(harness, KEY, 'round ended'));

    // The report's own launch and the round's end agree with the page; only the bar lines differ, as barFromStatuses names.
    expect(classified(events)).toEqual([
      `round held | barFromStatuses | ${BAR_RUNNING}`,
      `round opened | barFromStatuses | ${BAR_RUNNING}`,
    ]);
  });

  it('a retried round with a kept return: the returned reviewer stays returned while another one’s model host does not answer, and the retry ends the round', async () => {
    const harness = await reviewRun({
      'code-review-requirements': [returns],
      plan: [
        answer('holds', 'The finding holds.'),
        answer('holds', 'The finding holds.'),
        answer('holds', 'The finding holds.'),
      ],
      'code-review-code': [{ outage: { host: 'api.anthropic.com', detail: 'API Error: 502' } }, passes],
      'code-review-behavior': [passes],
    });
    const events: Event[] = [];
    const gate = holdEnds(blocks, ROUND_REVIEWERS);
    watchLaunches(harness, blocks, KEY, events, ROUND_REVIEWERS);
    const finished = harness.app.pipeline.step('code-review', KEY, { auto: true, startBy: 'machine' });
    await gate.untilParked(ROUND_REVIEWERS);
    events.push(await compareAt(harness, KEY, 'all ends held'));
    // Requirements and code end first; behavior stays held, so only their visits can be stored now.
    gate.release('code-review-requirements');
    gate.release('code-review-code');
    await untilVisitsStored(harness, KEY, ['code-review-requirements', 'code-review-code']);
    events.push(await compareAt(harness, KEY, 'outage stored, behavior held'));
    expect(runningVisits(events.at(-1)!, 'code-review-code')).toEqual([]);
    gate.release('code-review-behavior');
    await finished;
    events.push(await compareAt(harness, KEY, 'host did not answer'));
    const launchedBefore = blocks.steps.length;
    const retry = harness.tick();
    await gate.untilParked(['code-review-code']);
    events.push(await compareAt(harness, KEY, 'retried'));
    gate.release('code-review-code');
    gate.disarm();
    await retry;
    await harness.settle();
    // The retry relaunches only the reviewer that did not answer, so holding it holds every reviewer that can still write.
    const relaunched = blocks.steps.slice(launchedBefore).filter((step) => ROUND_REVIEWERS.includes(step));
    expect([...new Set(relaunched)]).toEqual(['code-review-code']);
    const bar = 'bar {"done":9,"running":1,"waiting":3,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}';
    expect(classified(events)).toEqual([
      `all ends held | barFromStatuses | ${bar}`,
      'host did not answer | reportReturnOnlySentBack | board code-review returned -> waiting',
      'host did not answer | reportReturnOnlySentBack | panel heading returned -> waiting',
      'launch code-review-report | keptReturnOpenRound | board code-review-requirements done -> returned',
      'launch code-review-report | waitedReadsWaited | visit code-review returned -> waiting',
      'launch plan | waitedReadsWaited | visit code-review returned -> waiting',
      `outage stored, behavior held | barFromStatuses | ${bar}`,
      `retried | barFromStatuses | ${bar}`,
      'retried | keptReturnOpenRound | board code-review-requirements done -> returned',
      'retried | waitedReadsWaited | visit code-review returned -> waiting',
    ]);
  });

  it('a reviewer whose start is held: the others already run, and it reads preparing until it launches', async () => {
    const harness = await reviewRun({
      'code-review-requirements': [passes],
      'code-review-code': [passes],
      'code-review-behavior': [passes],
    });
    const events: Event[] = [];
    const running = ['code-review-requirements', 'code-review-code'];
    const gate = holdEnds(blocks, running);
    // The held reviewer's start is admitted by the door and stops there, before its launch is recorded.
    let start!: () => void;
    const held = new Promise<void>((resolve) => (start = resolve));
    let admitted!: () => void;
    const reachedAdmitted = new Promise<void>((resolve) => (admitted = resolve));
    const door = harness.app.app.get(AgentDoor);
    const outside = door.outside.bind(door);
    jest.spyOn(door, 'outside').mockImplementation((request, launch) =>
      outside(
        request.step !== 'code-review-behavior'
          ? request
          : {
              ...request,
              admitted: async (startId) => {
                await request.admitted?.(startId);
                admitted();
                await held;
              },
            },
        launch,
      ),
    );
    watchLaunches(harness, blocks, KEY, events, ROUND_REVIEWERS);
    const round = harness.app.pipeline.step('code-review', KEY, { auto: true, startBy: 'machine' });
    await Promise.all([gate.untilParked(running), reachedAdmitted]);
    const moment = await compareAt(harness, KEY, 'start held');
    events.push(moment);
    start();
    gate.disarm();
    await round;
    events.push(await compareAt(harness, KEY, 'round ended'));

    expect(
      classified(events, { 'start held | board code-review-behavior running -> preparing': 'preparingUntilLaunched' }),
    ).toEqual([
      `start held | barFromStatuses | ${BAR_RUNNING}`,
      'start held | preparingUntilLaunched | board code-review-behavior running -> preparing',
    ]);
  });

  it('a review round held open: with reviewers working and after they end, the board and visits agree with the stored rows', async () => {
    const round = new HeldRound();
    const harness = await createFlowHarness(KEY, { realHost: true, realReview: true, runner: round });
    flow = harness;
    harness.fastWaits();
    const run = await harness.begin('merge-request');
    run.currentStep = 'code-review';
    await storeRun(harness.app.app.get(RunRepository), run);

    const events: Event[] = [];
    const finished = harness.app.pipeline.step('code-review', KEY);
    // Wait on the page, not on time: the other reviewers are held open and the first one has ended.
    while (
      round.held < REVIEW_STEPS.length - 1 ||
      (await readToday(harness, KEY)).board.get(REVIEW_STEPS[0]) !== 'done'
    ) {
      await flush();
    }
    events.push(await compareAt(harness, KEY, 'reviewers working'));
    round.release();
    await finished;
    await harness.app.settled();
    events.push(await compareAt(harness, KEY, 'round ended'));

    expect(classified(events)).toEqual([
      'reviewers working | barFromStatuses | bar {"done":9,"running":1,"waiting":3,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}',
    ]);
  });
});
