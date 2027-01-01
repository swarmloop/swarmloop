import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { RunRebase } from '../steps/run-rebase';
import { putStamped } from '../steps/shared/visits/gate.spec-helpers';
import { createFlowHarness, useGitlabOrigin } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { git, remember } from './runs.spec-helpers';
import { markTestStart } from './settle-wait';
import { storeRun } from './store-run.spec-helpers';
import {
  answer,
  asks,
  checkAnswers,
  done,
  firstPlan,
  met,
  passes,
  stepsHaveOwnInstants,
  untilVisitsStored,
  watchLaunches,
} from './step-status-compare-scripts.spec-helpers';
import {
  classified,
  compareAt,
  holdEnds,
  readToday,
  ROUND_REVIEWERS,
  type Event,
  type Flow,
} from './step-status-compare.spec-helpers';

/**
 * TEMPORARY: switch-server deletes this spec. One run on the real host goes through the events of a long flow: a reviewer
 * returns and asks, the planner rules the finding out, CI fails, implement runs again, the real rebase marks the later steps
 * to run again, and then a Stop, a Resume and the merge. The run page today is compared with the stored reading after each
 * event, and every difference is named by a Behavior change sentence (see step-status-compare.spec-helpers.ts).
 * The stored shapes of the migration stay in step-status-compare-shapes.e2e.spec.ts; no row here is written by SQL.
 */
const TEST_FILE = 'app/login/page.test.ts';

const holds = answer('holds', 'The finding holds.');

/** An implement launch that the spec holds, so that the run can be changed while its step is working. */
function holdImplement(blocks: BlockAgentRunner, launch: number): { arrived: Promise<void>; release: () => void } {
  let count = 0;
  let reached: () => void = () => undefined;
  let open: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  const gate = new Promise<void>((resolve) => (open = resolve));
  const run = blocks.run.bind(blocks);
  blocks.run = async (input) => {
    if (input.step === 'implement' && (count += 1) === launch) {
      reached();
      await gate;
    }
    return run(input);
  };
  return { arrived, release: open };
}

/** One run on the real host: its harness, the scripts of its agents, and the events compared so far. */
interface Long {
  /** Runs once, right after the next rebase marked its steps and they were compared: a person's act at that moment. */
  afterMarked?: () => Promise<void>;
  key: string;
  harness: Flow;
  blocks: BlockAgentRunner;
  runs: RunRepository;
  refused: string[];
  events: Event[];
  ref: () => string;
}

/** The default branch gets a test file after the feature branch was made. */
function landOnDefault(long: Long, file: string): void {
  const clone = join(long.harness.app.root, 'demo');
  git(clone, ['switch', 'main']);
  mkdirSync(join(clone, dirname(file)), { recursive: true });
  writeFileSync(join(clone, file), 'export {};\n');
  git(clone, ['add', file]);
  git(clone, ['commit', '-m', `test: ${file}`]);
  git(clone, ['push', 'origin', 'main']);
  git(clone, ['switch', 'holder']);
}

/** Compares the run at an event and keeps the event. */
async function at(long: Long, name: string): Promise<Event> {
  const event = await compareAt(long.harness, long.key, name);
  long.events.push(event);
  return event;
}

/**
 * The run as the long flow begins it: on the real host with the real implement, review and rebase, a branch with a commit
 * of its own and CI red on it. The rebase is wrapped as flow-default-test.e2e.spec.ts wraps it, so the real one runs, and
 * the steps it marks to run again are compared right after they are marked.
 */
async function openRun(key: string, events: Event[]): Promise<Long> {
  const feature = `feature/${key}-ship-the-field`;
  const blocks = new BlockAgentRunner({
    plan: [firstPlan, answer('ruled-out', 'The finding is wrong.'), holds, holds, holds],
    implement: [done, done, done],
    'code-review-requirements': [asks('The field is missing.', 'Is the field part of this change?'), met, met],
    'code-review-code': [passes, passes, passes],
    'code-review-behavior': [passes, passes, passes],
  });
  const refused = checkAnswers(blocks);
  const harness = await createFlowHarness(key, {
    blocks,
    realImplement: 'all',
    realReview: true,
    realHost: true,
    implementCommits: true,
  });
  harness.fastWaits();
  stepsHaveOwnInstants(harness, blocks);
  await useGitlabOrigin(harness.app, harness.tree);
  const runs = harness.app.app.get(RunRepository);
  const run = await remember(runs, harness.app.app.get(DocumentRepository), key, 'requirements', 'waiting');
  run.codeHost = 'gitlab';
  await storeRun(runs, run);
  // The scripted commit step pushes nothing and leaves no pipeline ref, so the ref of the pushed head stands for it.
  const ref = (): string => `project: group/demo\nref: ${feature}\nsha: ${git(harness.tree, ['rev-parse', 'HEAD'])}\n`;
  await putStamped(harness.app.app, run, 'pipeline_ref', ref(), ['demo']);
  writeFileSync(join(harness.tree, 'src', 'field.ts'), 'export const field = 1;\n');
  git(harness.tree, ['add', 'src/field.ts']);
  git(harness.tree, ['commit', '-m', 'feat: the field']);
  git(harness.tree, ['push', 'origin', feature]);
  harness.host.ci.failBranch(feature, `FAIL ${TEST_FILE}\n  Cannot find module '../page'\n`);
  const long: Long = { key, harness, blocks, runs, refused, events, ref };

  const rebase = harness.app.app.get(RunRebase);
  const original = rebase.rebase.bind(rebase);
  jest.spyOn(rebase, 'rebase').mockImplementation(async (...args) => {
    const next = await original(...args);
    git(harness.tree, ['push', '--force', 'origin', feature]);
    const current = (await runs.findRun(key))!;
    await putStamped(harness.app.app, current, 'pipeline_ref', ref(), ['demo']);
    await putStamped(harness.app.app, current, 'review_report', '- the field ships\n', ['demo']);
    harness.host.ci.pass(git(harness.tree, ['rev-parse', 'HEAD']));
    return next;
  });
  const markAgain = runs.markAgain.bind(runs);
  jest.spyOn(runs, 'markAgain').mockImplementation(async (...args) => {
    await markAgain(...args);
    harness.app.clock.advance(60_000);
    const marked = await at(long, 'marked again');
    // The steps the rebase runs again read again on both sides.
    expect(marked.shown.board.get('commit')).toBe('again');
    expect((await readToday(harness, key)).board.get('commit')).toBe('again');
    const act = long.afterMarked;
    long.afterMarked = undefined;
    await act?.();
  });
  return long;
}

type Gate = ReturnType<typeof holdEnds>;

/**
 * A reviewer returns and asks, the planner rules the finding out, CI fails, implement runs again and is stopped and
 * resumed while the default branch moves, and the real rebase takes the run on until it waits on the merge.
 */
async function driveToStop(long: Long): Promise<Gate> {
  const { harness, blocks, key } = long;
  const gate = holdEnds(blocks, ROUND_REVIEWERS, harness);
  // The implement that the red CI sends the run back to is held, so the default branch can move while it works.
  const held = holdImplement(blocks, 2);
  // Installed before the launch watch, so the watch compares the launch before it is held.
  watchLaunches(harness, blocks, key, long.events, ROUND_REVIEWERS);
  const drive = harness.app.pipeline.runThrough(key, { auto: true });
  await gate.untilParked(ROUND_REVIEWERS);
  await at(long, 'all ends held');
  await gate.end('code-review-requirements');
  await untilVisitsStored(harness, key, ['code-review-requirements']);
  await at(long, 'asker ended, others held');
  await gate.endAll();
  await gate.untilVisitsStoredInOrder(ROUND_REVIEWERS);
  await held.arrived;
  await at(long, 'CI failed, implement again');
  // A person stops the run while implement works; the step ends and the run stays stopped until it is resumed.
  await harness.app.app.get(CommandService).submit('stop', key, {});
  held.release();
  await drive;
  await harness.settle();
  expect((await long.runs.findRun(key))?.status).toBe('stopped');
  await at(long, 'stopped');
  return gate;
}

/** The person resumes the run and the second round is held while the default branch moves, then the rebase is stopped. */
async function driveThroughRebase(long: Long, gate: Gate): Promise<void> {
  const { harness, key } = long;
  const resuming = harness.person('resume');
  await gate.untilParked(ROUND_REVIEWERS);
  await at(long, 'second round held');
  // The default branch moves while the round is held, so the red CI after it is met by the rebase.
  landOnDefault(long, TEST_FILE);
  // A person stops the run right after the rebase marked its steps, while they still read again.
  long.afterMarked = async () => {
    const [marked] = long.events.slice(-1);
    expect([...marked.shown.board.values()]).toContain('again');
    await harness.app.app.get(CommandService).submit('stop', key, {});
  };
  gate.disarm();
  await resuming;
  await harness.settle();
  expect((await long.runs.findRun(key))?.status).toBe('stopped');
  await at(long, 'stopped after the rebase');
}

/** A second resume takes the run on until it waits on the merge. */
async function driveFromRebase(long: Long): Promise<void> {
  const { harness } = long;
  await harness.person('resume');
  await at(long, 'resumed after the rebase');
  for (let pass = 0; pass < 5; pass += 1) {
    await harness.tick();
    await harness.app.settled();
  }
  await at(long, 'waiting on the merge');
}

describe('stored step statuses against what the run page shows today, through one long run', () => {
  const events: Event[] = [];
  let long: Long;

  beforeAll(async () => {
    // The waits of each hook count from its own start, not from an earlier hook or the load of the module.
    markTestStart();
    long = await openRun('PROJ-881', events);
  });

  let gate: Gate;

  beforeAll(async () => {
    markTestStart();
    gate = await driveToStop(long);
  });

  beforeAll(async () => {
    markTestStart();
    await driveThroughRebase(long, gate);
  });

  beforeAll(async () => {
    markTestStart();
    await driveFromRebase(long);
  });

  beforeAll(async () => {
    // The merge ends the run.
    markTestStart();
    const { harness } = long;
    // The merge fetches from the bare origin on disk, as the project-base flow points its clone.
    git(join(harness.app.root, 'demo'), ['remote', 'set-url', 'origin', join(harness.app.root, 'demo.git')]);
    await harness.host.mergeMergeRequest('group/demo', 1);
    await harness.tick();
    await harness.settle();
    await at(long, 'merged');
  });

  it('each event reads as the page shows it, and the run ends merged', async () => {
    expect(long.refused).toEqual([]);
    expect(events.at(-1)?.shown.status).toBe('done');
    // The ask, the rule-out, the red CI, implement again and the rebase each ran: the run went through them, not around them.
    expect(long.blocks.steps.filter((step) => step === 'implement')).toHaveLength(3);
    expect(long.blocks.steps.filter((step) => step === 'plan')).toHaveLength(2);
    // The real rebase holds the run while it is stored waiting: the stored row of the current step reads running.
    const rebasing = events.find((event) => event.at === 'marked again')!.shown;
    expect(rebasing.board.get(rebasing.currentStep)).toBe('running');
    const bar = (from: string, to: string): string => `${from} -> ${to}`;
    expect(classified(events)).toEqual([
      `CI failed, implement again | barFromStatuses | bar ${bar('{"done":6,"running":1,"waiting":6,"blocked":0}', '{"done":11,"running":1,"waiting":1,"blocked":0}')}`,
      'CI failed, implement again | ruledOutReadsDone | board code-review-requirements returned -> done',
      'CI failed, implement again | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'CI failed, implement again | waitedReadsWaited | visit code-review returned -> waiting',
      `all ends held | barFromStatuses | bar ${bar('{"done":9,"running":1,"waiting":3,"blocked":0}', '{"done":9,"running":0,"waiting":4,"blocked":0}')}`,
      `asker ended, others held | barFromStatuses | bar ${bar('{"done":9,"running":1,"waiting":3,"blocked":0}', '{"done":9,"running":0,"waiting":4,"blocked":0}')}`,
      `launch code-review-report | barFromStatuses | bar ${bar('{"done":9,"running":1,"waiting":3,"blocked":0}', '{"done":11,"running":1,"waiting":1,"blocked":0}')}`,
      'launch code-review-report | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'launch code-review-report | waitedReadsWaited | visit code-review returned -> waiting',
      `launch implement | barFromStatuses | bar ${bar('{"done":6,"running":1,"waiting":6,"blocked":0}', '{"done":11,"running":1,"waiting":1,"blocked":0}')}`,
      'launch implement | ruledOutReadsDone | board code-review-requirements returned -> done',
      'launch implement | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'launch implement | waitedReadsWaited | visit code-review returned -> waiting',
      `launch implement-improve | barFromStatuses | bar ${bar('{"done":7,"running":1,"waiting":5,"blocked":0}', '{"done":11,"running":1,"waiting":1,"blocked":0}')}`,
      'launch implement-improve | ruledOutReadsDone | board code-review-requirements returned -> done',
      'launch implement-improve | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'launch implement-improve | waitedReadsWaited | visit code-review returned -> waiting',
      `launch plan | barFromStatuses | bar ${bar('{"done":9,"running":1,"waiting":3,"blocked":0}', '{"done":9,"running":0,"waiting":4,"blocked":0}')}`,
      'launch plan | plannerTurnKeepsStored | board code-review preparing -> waiting',
      'launch plan | plannerTurnKeepsStored | board code-review-behavior preparing -> done',
      'launch plan | plannerTurnKeepsStored | board code-review-code preparing -> done',
      'launch plan | plannerTurnKeepsStored | board code-review-requirements preparing -> returned',
      'launch plan | plannerTurnKeepsStored | panel heading preparing -> waiting',
      'launch plan | waitedReadsWaited | visit code-review returned -> waiting',
      `marked again | barFromStatuses | bar ${bar('{"done":8,"running":1,"waiting":4,"blocked":0}', '{"done":9,"running":1,"waiting":3,"blocked":0}')}`,
      'marked again | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'marked again | waitedReadsWaited | visit code-review returned -> waiting',
      'marked again | waitedReadsWaited | visit pipeline returned -> waiting',
      'merged | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'merged | waitedReadsWaited | visit code-review returned -> waiting',
      'merged | waitedReadsWaited | visit pipeline returned -> waiting',
      'resumed after the rebase | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'resumed after the rebase | waitedReadsWaited | visit code-review returned -> waiting',
      'resumed after the rebase | waitedReadsWaited | visit pipeline returned -> waiting',
      `second round held | barFromStatuses | bar ${bar('{"done":9,"running":1,"waiting":3,"blocked":0}', '{"done":11,"running":0,"waiting":2,"blocked":0}')}`,
      'second round held | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'second round held | waitedReadsWaited | visit code-review returned -> waiting',
      `stopped after the rebase | barFromStatuses | bar {"done":8,"running":0,"waiting":5,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}`,
      'stopped after the rebase | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'stopped after the rebase | waitedReadsWaited | visit code-review returned -> waiting',
      'stopped after the rebase | waitedReadsWaited | visit pipeline returned -> waiting',
      `stopped | barFromStatuses | bar {"done":6,"running":0,"waiting":7,"blocked":0} -> {"done":11,"running":0,"waiting":2,"blocked":0}`,
      'stopped | ruledOutReadsDone | board code-review-requirements returned -> done',
      'stopped | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'stopped | waitedReadsWaited | visit code-review returned -> waiting',
      'waiting on the merge | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'waiting on the merge | waitedReadsWaited | visit code-review returned -> waiting',
      'waiting on the merge | waitedReadsWaited | visit pipeline returned -> waiting',
    ]);
    jest.restoreAllMocks();
  });
});

describe('stored step statuses against what the run page shows today, when a run moves back after a rebase', () => {
  let long: Long;

  let gate: Gate;

  beforeAll(async () => {
    markTestStart();
    long = await openRun('PROJ-882', []);
  });

  beforeAll(async () => {
    markTestStart();
    gate = await driveToStop(long);
  });

  beforeAll(async () => {
    markTestStart();
    await driveThroughRebase(long, gate);
  });

  beforeAll(async () => {
    markTestStart();
    await driveFromRebase(long);
    long.events = [];
  });

  beforeAll(async () => {
    // The default branch moves again and a person rebases the run: it starts at checks, whose visit is older than the
    // rebase. The pipeline's start is held, so checks has not run when the person replays implement.
    markTestStart();
    const { harness, key } = long;
    jest.spyOn(harness.app.pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    landOnDefault(long, 'app/home/page.test.ts');
    await harness.app.app.get(CommandService).submit('rebase', key, {});
    await harness.settle();
    await at(long, 'rebased, checks not run');
    await harness.app.app.get(CommandService).submit('replay', key, { step: 'implement', prompt: 'Change it again.' });
    await harness.settle();
    await harness.app.settled();
    await at(long, 'replayed to implement');
  });

  it('reads checks again in the stored rows as the run page does, before checks has run', async () => {
    expect(long.refused).toEqual([]);
    const rebased = long.events.find((event) => event.at === 'rebased, checks not run')!;
    const replayed = long.events.at(-1)!;
    expect(rebased.shown.currentStep).toBe('checks');
    expect(replayed.shown.currentStep).toBe('implement');
    expect(replayed.shown.board.get('checks')).toBe('again');
    expect((await readToday(long.harness, long.key)).board.get('checks')).toBe('again');
    // The bar counts from the stored statuses; the old visit of the reviewer and the waited visits read as the sentences name them.
    const bar = (from: string, to: string): string =>
      `bar {"done":${from},"running":0,"waiting":${13 - Number(from)},"blocked":0} -> {"done":${to},"running":0,"waiting":${13 - Number(to)},"blocked":0}`;
    expect(classified(long.events)).toEqual([
      `marked again | barFromStatuses | ${bar('8', '9')}`,
      'marked again | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'marked again | waitedReadsWaited | visit code-review returned -> waiting',
      'marked again | waitedReadsWaited | visit pipeline returned -> waiting',
      `rebased, checks not run | barFromStatuses | ${bar('8', '9')}`,
      'rebased, checks not run | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'rebased, checks not run | waitedReadsWaited | visit code-review returned -> waiting',
      'rebased, checks not run | waitedReadsWaited | visit pipeline returned -> waiting',
      `replayed to implement | barFromStatuses | ${bar('6', '8')}`,
      'replayed to implement | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'replayed to implement | waitedReadsWaited | visit code-review returned -> waiting',
      'replayed to implement | waitedReadsWaited | visit pipeline returned -> waiting',
    ]);
    jest.restoreAllMocks();
  });
});
