import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { STEPS } from '../contract/steps/steps';
import type { StepProgress } from '../contract/views/run-progress';
import { RunListRows } from '../api/run-queries/run-list/rows';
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
  holdEnds,
  met,
  passes,
  ROUND_REVIEWERS,
  stepsHaveOwnInstants,
  untilVisitsStored,
  readRun,
  disagreements,
  type Flow,
  type Gate,
  type Shown,
} from './step-status-flow.spec-helpers';

/**
 * One run on the real host goes through the events of a long flow: a reviewer returns and asks, the planner rules the finding
 * out, CI fails, implement runs again, the real rebase marks the later steps to run again, and then a Stop, a Resume and the
 * merge. Each event is recorded in order, and the run is read after each one.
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

/** One run on the real host: its harness, the scripts of its agents, and the events recorded so far. */
interface Long {
  /** Runs once, right after the next rebase marked its steps: a person's act at that moment. */
  afterMarked?: () => Promise<void>;
  key: string;
  harness: Flow;
  blocks: BlockAgentRunner;
  runs: RunRepository;
  refused: string[];
  events: string[];
  /** The page read at each event, in order. */
  seen: Shown[];
  /** The bar of the runs list read at each event, in order. */
  listed: (StepProgress | undefined)[];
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

/** Records an event of the run, in the order it happened, and reads the run page once the writes before it are stored. */
async function at(long: Long, name: string): Promise<void> {
  long.events.push(name);
  long.seen.push(await readRun(long.harness, long.key));
  const rows = (await long.harness.app.app.get(RunListRows).read()).view.runs;
  long.listed.push(rows.find((row) => row.key === long.key)?.steps);
}

/** The bar the board's words make for the flow's 13 steps: done and skipped are done, preparing and running run, failed is blocked, the rest wait. */
function barOfBoard(board: Shown['board']): StepProgress {
  const bar: StepProgress = { done: 0, running: 0, waiting: 0, blocked: 0 };
  for (const step of STEPS.filter((name) => name !== 'done')) {
    const word = board[step];
    if (word === 'done' || word === 'skipped') bar.done += 1;
    else if (word === 'preparing' || word === 'running') bar.running += 1;
    else if (word === 'failed') bar.blocked += 1;
    else bar.waiting += 1;
  }
  return bar;
}

/**
 * The run as the long flow begins it: on the real host with the real implement, review and rebase, a branch with a commit
 * of its own and CI red on it. The rebase runs for real, and the steps it marks to run again are recorded right after.
 */
async function openRun(key: string): Promise<Long> {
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
  const long: Long = { key, harness, blocks, runs, refused, events: [], seen: [], listed: [], ref };
  // The list is read once before the first event, so that every later read of it depends on the live changes alone.
  await harness.app.app.get(RunListRows).read();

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
    await at(long, 'marked again');
    const act = long.afterMarked;
    long.afterMarked = undefined;
    await act?.();
  });
  return long;
}

/**
 * A reviewer returns and asks, the planner rules the finding out, CI fails, implement runs again and is stopped while it
 * works, and the run waits stopped.
 */
async function driveToStop(long: Long): Promise<Gate> {
  const { harness, blocks, key } = long;
  const gate = holdEnds(blocks, ROUND_REVIEWERS, harness);
  // The implement that the red CI sends the run back to is held, so the default branch can move while it works.
  const held = holdImplement(blocks, 2);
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

/** The steps the page shows at an event: each with its board word and the shown words of its visits, the idle ones left out. */
function render(shown: Shown): { run: string; steps: string[] } {
  const steps = Object.entries(shown.board)
    .filter(([name, word]) => word !== 'idle' || (shown.visits[name] ?? []).length > 0)
    .map(([name, word]) => {
      const visits = shown.visits[name] ?? [];
      return visits.length > 0 ? `${name} ${word} [${visits.join(', ')}]` : `${name} ${word}`;
    });
  return { run: `${shown.status} at ${shown.currentStep}`, steps };
}

/** The steps built before the first review round, with their one visit each. */
const BUILT = [
  'requirements done [done]',
  'prepare done [done]',
  'research done [done]',
  'plan done [done]',
  'plan-improve done [done]',
  'branch done [done]',
  'implement done [done]',
  'implement-improve done [done]',
  'checks done [done]',
];

/** The steps after the red CI sent the run back: plan has two visits, and the round's reviewers and the report are done. */
const SENT_BACK = [
  'requirements done [done]',
  'prepare done [done]',
  'research done [done]',
  'plan done [done, done]',
  'plan-improve done [done]',
  'branch done [done]',
];
const SENT_BACK_TAIL = [
  'implement-improve done [done]',
  'checks done [done]',
  'code-review-requirements done [returned]',
  'code-review-code done [done]',
  'code-review-behavior done [done]',
  'code-review done [returned, done]',
  'commit done [done]',
  'merge-request done [done]',
  'pipeline returned [returned]',
];

/** The steps once the second round and the checks ran again: each earlier visit stays, the later steps read again. */
const SECOND_ROUND_DONE = ['implement done [done, killed, done]', 'implement-improve done [done, done]'];
const REVIEW_DONE = [
  'code-review-requirements done [returned, done]',
  'code-review-code done [done, done]',
  'code-review-behavior done [done, done]',
  'code-review done [returned, done, done]',
];
const AGAIN = ['commit again [done, done]', 'merge-request again [done, done]', 'pipeline again [returned, returned]'];
const MERGED = [
  ...SENT_BACK,
  ...SECOND_ROUND_DONE,
  'checks done [done, done, done]',
  ...REVIEW_DONE,
  'commit done [done, done, done]',
  'merge-request done [done, done, done]',
  'pipeline done [returned, returned, done]',
  'done done',
];

// The panel shows the visit's own word, the board the step's: the few places they differ are listed here, each with why.
//  - the report waits while the round's reviewers work (the board keeps the waiting report), and its live visit reads running;
//  - a reviewer whose finding the planner ruled out reads done on the board, and the panel still shows the reviewer's own return;
//  - a step a Stop ended reads stopped on the board and its killed visit killed;
//  - the checks step of a held rebase reads running on the board with no live visit, as the run is stored waiting.
const REPORT_WAITS = 'code-review: board waiting, panel running';
const RULED_OUT = 'code-review-requirements: board done, panel returned';

/** The page at each event of the run, in order: the run, its steps with their board word and visit words, and where they differ. */
const SEEN = [
  {
    at: 'all ends held',
    run: 'running at code-review',
    steps: [
      ...BUILT,
      'code-review-requirements running [live]',
      'code-review-code running [live]',
      'code-review-behavior running [live]',
      'code-review waiting [live]',
    ],
    differ: [REPORT_WAITS],
  },
  {
    at: 'asker ended, others held',
    run: 'running at code-review',
    steps: [
      ...BUILT,
      'code-review-requirements returned [returned]',
      'code-review-code running [live]',
      'code-review-behavior running [live]',
      'code-review waiting [live]',
    ],
    differ: [REPORT_WAITS],
  },
  {
    at: 'CI failed, implement again',
    run: 'running at implement',
    steps: [...SENT_BACK, 'implement running [done, live]', ...SENT_BACK_TAIL],
    differ: [RULED_OUT],
  },
  {
    at: 'stopped',
    run: 'stopped at implement',
    steps: [...SENT_BACK, 'implement stopped [done, killed]', ...SENT_BACK_TAIL],
    differ: ['implement: board stopped, panel killed', RULED_OUT],
  },
  {
    at: 'second round held',
    run: 'running at code-review',
    steps: [
      ...SENT_BACK,
      ...SECOND_ROUND_DONE,
      'checks done [done, done]',
      'code-review-requirements running [returned, live]',
      'code-review-code running [done, live]',
      'code-review-behavior running [done, live]',
      'code-review waiting [returned, done, live]',
      'commit done [done]',
      'merge-request done [done]',
      'pipeline returned [returned]',
    ],
    differ: [REPORT_WAITS],
  },
  {
    at: 'marked again',
    run: 'running at checks',
    steps: [...SENT_BACK, ...SECOND_ROUND_DONE, 'checks running [done, done]', ...REVIEW_DONE, ...AGAIN],
    differ: ['checks: board running, panel done'],
  },
  {
    at: 'stopped after the rebase',
    run: 'stopped at checks',
    steps: [...SENT_BACK, ...SECOND_ROUND_DONE, 'checks stopped [done, done]', ...REVIEW_DONE, ...AGAIN],
    differ: ['checks: board stopped, panel done'],
  },
  { at: 'resumed after the rebase', run: 'done at done', steps: MERGED, differ: [] },
  { at: 'waiting on the merge', run: 'done at done', steps: MERGED, differ: [] },
  { at: 'merged', run: 'done at done', steps: MERGED, differ: [] },
];

describe('step statuses through one long run on the real host', () => {
  let long: Long;

  beforeAll(async () => {
    // The waits of each stage count from their own start, not from an earlier stage or the load of the module.
    markTestStart();
    long = await openRun('PROJ-881');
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

  it('records each event of the run in order, and the run ends merged', () => {
    expect(long.refused).toEqual([]);
    // The ask, the rule-out, the red CI, implement again and the rebase each ran: the run went through them, not around them.
    expect(long.blocks.steps.filter((step) => step === 'implement')).toHaveLength(3);
    expect(long.blocks.steps.filter((step) => step === 'plan')).toHaveLength(2);
    expect(
      long.seen.map((shown, index) => ({ at: long.events[index], ...render(shown), differ: disagreements(shown) })),
    ).toEqual(SEEN);
    // The list's bar agrees with the board after each event.
    expect(long.listed).toEqual(long.seen.map((shown) => barOfBoard(shown.board)));
    expect(long.events).toEqual([
      'all ends held',
      'asker ended, others held',
      'CI failed, implement again',
      'stopped',
      'second round held',
      'marked again',
      'stopped after the rebase',
      'resumed after the rebase',
      'waiting on the merge',
      'merged',
    ]);
  });
});
