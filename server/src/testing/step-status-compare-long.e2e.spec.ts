import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { DataSource } from 'typeorm';
import { join } from 'path';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { CommandService } from '../pipeline/commands/command.service';
import { createFlowHarness, useGitlabOrigin } from './flow-harness';
import { markTestStart } from './settle-wait';
import { storeRun } from './store-run.spec-helpers';
import { putStamped } from '../steps/shared/visits/gate.spec-helpers';
import { RunRebase } from '../steps/run-rebase';
import { settle } from './faults/settle.spec-helpers';
import { BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { approvedRun } from './implement-flow.spec-helpers';
import { migrate } from '../history/migrations/postgres/step-statuses.spec-helpers';
import { git, remember } from './runs.spec-helpers';
import {
  answer,
  asks,
  done,
  firstPlan,
  checkAnswers,
  met,
  metAgain,
  passes,
  stepsHaveOwnInstants,
  untilVisitsStored,
  watchLaunches,
} from './step-status-compare-scripts.spec-helpers';
import {
  classified,
  compareAt,
  compareHeldRound,
  readToday,
  holdEnds,
  ROUND_REVIEWERS,
  type Event,
  type Flow,
} from './step-status-compare.spec-helpers';

/**
 * TEMPORARY: switch-server deletes this spec. Two runs go through the events of a long flow, and the run page today is
 * compared with the stored reading after each event. The first run has a reviewer that returns and asks, the planner that
 * rules it out, a Stop and a Rebase; the second has a red CI, implement again, a Stop, a Resume and the merge. Every
 * difference is named by a Behavior change sentence (see step-status-compare.spec-helpers.ts) and each test asserts
 * its exact list.
 */
const CI_LOG = 'FAIL src/readme.spec.ts\n  expected 1 to be 2';

/** The run's approved plan, kept beside the return the red pipeline wrote. */
async function approvedPlan(harness: Flow, key: string): Promise<void> {
  const run = await harness.app.app.get(RunRepository).findRun(key);
  const notes = await harness.app.app.get(DocumentRepository).latestBody(key, 'return');
  await approvedRun(harness, key, run?.currentStep ?? 'implement');
  if (run && notes) await harness.app.app.get(DocumentRepository).putDocument(run, 'return', notes);
}

/** An implement launch that the spec holds, so that a person's Stop reaches a run that is working. */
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

const holds = answer('holds', 'The finding holds.');

describe('stored step statuses against what the run page shows today, through a long flow', () => {
  let flow: Flow | undefined;

  let refused: string[] = [];

  afterEach(async () => {
    expect(refused).toEqual([]);
    jest.restoreAllMocks();
    await flow?.close();
    flow = undefined;
  });

  const at = async (harness: Flow, key: string, events: Event[], name: string): Promise<Event> => {
    const event = await compareAt(harness, key, name);
    events.push(event);
    return event;
  };

  it('a reviewer that returns and asks, the planner rules it out, a Stop and a Rebase: each event reads as the page shows it', async () => {
    const key = 'PROJ-881';
    const blocks = new BlockAgentRunner({
      plan: [firstPlan, answer('ruled-out', 'The finding is wrong.')],
      implement: [done, done],
      'code-review-requirements': [asks('The field is missing.', 'Is the field part of this change?'), metAgain],
      'code-review-code': [passes, passes],
      'code-review-behavior': [passes, passes],
    });
    refused = checkAnswers(blocks);
    const harness = await createFlowHarness(key, {
      blocks,
      realImplement: 'all',
      realReview: true,
      implementCommits: true,
    });
    flow = harness;
    harness.fastWaits();
    stepsHaveOwnInstants(harness, blocks);
    const documents = harness.app.app.get(DocumentRepository);
    const run = await remember(harness.app.app.get(RunRepository), documents, key, 'plan', 'waiting');
    await documents.putDocument(run, 'requirement_list', '[{"id":"R1","text":"ship the field"}]\n');
    mkdirSync(join(harness.app.root, 'worktrees', key, 'demo'), { recursive: true });
    const events: Event[] = [];
    const held = holdImplement(blocks, 1);
    const gate = holdEnds(blocks, ROUND_REVIEWERS);
    watchLaunches(harness, blocks, key, events, ROUND_REVIEWERS);

    const drive = harness.app.pipeline.runThrough(key, { auto: true });
    await held.arrived;
    await harness.app.app.get(CommandService).submit('stop', key, {});
    held.release();
    await drive;
    await settle(harness.app);
    await at(harness, key, events, 'stopped');
    // The Rebase takes the stopped run on through the review round, where every reviewer is held and the asker ends first.
    const rebased = harness.app.app.get(CommandService).submit('rebase', key, {});
    await gate.untilParked(ROUND_REVIEWERS);
    await at(harness, key, events, 'round held');
    gate.release('code-review-requirements');
    await untilVisitsStored(harness, key, ['code-review-requirements']);
    await at(harness, key, events, 'asker ended, others held');
    gate.disarm();
    await rebased;
    await settle(harness.app);
    await at(harness, key, events, 'end');

    expect(events.at(-1)?.shown.status).toBe('done');
    const bar = 'bar {"done":9,"running":1,"waiting":3,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}';
    expect(classified(events)).toEqual([
      `asker ended, others held | barFromStatuses | ${bar}`,
      'end | ruledOutReadsDone | board code-review-requirements returned -> done',
      'end | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'end | waitedReadsWaited | visit code-review returned -> waiting',
      'launch code-review-report | ruledOutReadsDone | visit code-review-requirements returned -> done',
      'launch code-review-report | waitedReadsWaited | visit code-review returned -> waiting',
      `launch plan | barFromStatuses | ${bar}`,
      'launch plan | plannerTurnKeepsStored | board code-review preparing -> waiting',
      'launch plan | plannerTurnKeepsStored | board code-review-behavior preparing -> done',
      'launch plan | plannerTurnKeepsStored | board code-review-code preparing -> done',
      'launch plan | plannerTurnKeepsStored | board code-review-requirements preparing -> returned',
      'launch plan | plannerTurnKeepsStored | panel heading preparing -> waiting',
      'launch plan | waitedReadsWaited | visit code-review returned -> waiting',
      `round held | barFromStatuses | ${bar}`,
    ]);
  });

  /** A run begun at the pipeline on the fake host, its rows those the status migration writes for a run that passed the steps before. */
  async function pipelineRun(
    key: string,
    scripts: Record<string, ScriptedAnswer[]>,
  ): Promise<{ harness: Flow; blocks: BlockAgentRunner }> {
    const blocks = new BlockAgentRunner(scripts);
    refused = checkAnswers(blocks);
    const harness = await createFlowHarness(key, {
      blocks,
      realImplement: 'all',
      realReview: true,
      realHost: true,
      implementCommits: true,
    });
    flow = harness;
    harness.fastWaits();
    stepsHaveOwnInstants(harness, blocks);
    const run = await harness.begin('pipeline');
    // The review that the begun run stands after was a visit of the run: its finished row is what the migration reads.
    await harness.app.app
      .get(DataSource)
      .query(`DELETE FROM step_stats WHERE run_id = $1 AND step = 'code-review' AND finished_at IS NULL`, [run.id]);
    await harness.app.app.get(DataSource).query(
      `INSERT INTO step_stats (run_id, step, attempt, started_at, finished_at, duration_ms, status)
       VALUES ($1, 'code-review', 1, $2, $2, 0, 'done')`,
      [run.id, new Date(harness.app.clock.now() - 3_600_000).toISOString()],
    );
    return { harness, blocks };
  }

  it('a red CI sends the run back to implement, a Stop and a Resume: each event reads as the page shows it', async () => {
    const key = 'PROJ-882';
    const { harness, blocks } = await pipelineRun(key, {
      implement: [done, done],
      'code-review-requirements': [met],
      'code-review-code': [passes],
      'code-review-behavior': [passes],
      plan: [holds, holds, holds],
    });
    harness.host.ci.fail(git(harness.tree, ['rev-parse', 'HEAD']), CI_LOG);
    await harness.app.pipeline.step('pipeline', key);
    // The plan the implement steps start from; the red pipeline's notes stay the run's return.
    await approvedPlan(harness, key);
    await migrate(harness.app.app.get(DataSource));
    const events: Event[] = [];
    await at(harness, key, events, 'CI failed');

    const held = holdImplement(blocks, 1);
    const gate = holdEnds(blocks, ROUND_REVIEWERS);
    watchLaunches(harness, blocks, key, events, ROUND_REVIEWERS);
    const returning = harness.person('resume');
    await held.arrived;
    await at(harness, key, events, 'implement again');
    await harness.app.app.get(CommandService).submit('stop', key, {});
    held.release();
    await returning;
    await settle(harness.app);
    await at(harness, key, events, 'stopped');
    const resuming = harness.person('resume');
    await gate.untilParked(ROUND_REVIEWERS);
    await at(harness, key, events, 'round held');
    gate.disarm();
    await resuming;
    await settle(harness.app);
    await at(harness, key, events, 'resumed');

    const bar = (from: [number, number, number], to: [number, number, number]): string =>
      `bar {"done":${from[0]},"running":${from[1]},"waiting":${from[2]},"blocked":0} -> {"done":${to[0]},"running":${to[1]},"waiting":${to[2]},"blocked":0}`;
    expect(classified(events)).toEqual([
      `CI failed | barFromStatuses | ${bar([6, 0, 7], [7, 0, 6])}`,
      `implement again | barFromStatuses | ${bar([6, 1, 6], [7, 1, 5])}`,
      `launch implement | barFromStatuses | ${bar([6, 1, 6], [7, 1, 5])}`,
      `launch implement-improve | barFromStatuses | ${bar([7, 1, 5], [8, 1, 4])}`,
      `round held | barFromStatuses | ${bar([9, 1, 3], [9, 0, 4])}`,
      `stopped | barFromStatuses | ${bar([6, 0, 7], [7, 0, 6])}`,
    ]);
  });

  it('a pipeline that passes waits on the merge, and the merge ends the run: each event reads as the page shows it', async () => {
    const key = 'PROJ-883';
    const { harness } = await pipelineRun(key, {});
    harness.host.ci.pass(git(harness.tree, ['rev-parse', 'HEAD']));
    await migrate(harness.app.app.get(DataSource));
    const events: Event[] = [];
    await harness.app.pipeline.step('pipeline', key);
    await at(harness, key, events, 'waiting on the merge');
    // The merge fetches from the bare origin on disk, as the project-base flow points its clone.
    git(join(harness.app.root, 'demo'), ['remote', 'set-url', 'origin', join(harness.app.root, 'demo.git')]);
    await harness.host.mergeMergeRequest('group/demo', 1);
    await harness.tick();
    await harness.settle();
    await at(harness, key, events, 'merged');

    expect(events.at(-1)?.shown.status).toBe('done');
    expect(classified(events)).toEqual([]);
  });

  // The flow takes the time of a real implement and a real review, so its stages are hooks, each with a time of its own.
  describe('one real run: the review, the wait on the merge, a red CI and a rebase that marks steps to run again', () => {
    const key = 'PROJ-884';
    const feature = `feature/${key}-ship-the-field`;
    const testFile = 'app/login/page.test.ts';
    const events: Event[] = [];
    let blocks: BlockAgentRunner;
    let harness: Flow;
    let runs: RunRepository;
    let ref: () => string;

    beforeAll(async () => {
      // The waits of this hook count from here, not from an earlier test or the load of the module.
      markTestStart();
      blocks = new BlockAgentRunner({ plan: [firstPlan, holds, holds, holds] });
      refused = checkAnswers(blocks);
      harness = await createFlowHarness(key, { blocks, realImplement: 'all', realReview: true, realHost: true });
      flow = harness;
      harness.fastWaits();
      stepsHaveOwnInstants(harness, blocks);
      await useGitlabOrigin(harness.app, harness.tree);
      runs = harness.app.app.get(RunRepository);
      const run = await remember(runs, harness.app.app.get(DocumentRepository), key, 'requirements', 'waiting');
      run.codeHost = 'gitlab';
      await storeRun(runs, run);
      // The scripted commit step pushes nothing and leaves no pipeline ref, so the ref of the pushed head stands for it.
      ref = () => `project: group/demo\nref: ${feature}\nsha: ${git(harness.tree, ['rev-parse', 'HEAD'])}\n`;
      await putStamped(harness.app.app, run, 'pipeline_ref', ref(), ['demo']);

      // The base moves and CI goes red: the rebase marks the steps that run again, and is held until they are compared.
      const rebase = harness.app.app.get(RunRebase);
      const original = rebase.rebase.bind(rebase);
      jest.spyOn(rebase, 'rebase').mockImplementation(async (...args) => {
        const next = await original(...args);
        git(harness.tree, ['push', '--force', 'origin', feature]);
        const current = (await runs.findRun(key))!;
        await putStamped(harness.app.app, current, 'pipeline_ref', ref(), ['demo']);
        await putStamped(harness.app.app, current, 'review_report', '- the field ships\n', ['demo']);
        return next;
      });
      const markAgain = runs.markAgain.bind(runs);
      jest.spyOn(runs, 'markAgain').mockImplementation(async (...args) => {
        await markAgain(...args);
        harness.app.clock.advance(60_000);
        const marked = await at(harness, key, events, 'marked again');
        // The steps the rebase runs again read again on both sides; commit really ran, so it is one of them.
        expect(marked.shown.board.get('commit')).toBe('again');
        const today = await readToday(harness, key);
        expect(today.board.get('commit')).toBe('again');
      });
      writeFileSync(join(harness.tree, 'src', 'field.ts'), 'export const field = 1;\n');
      git(harness.tree, ['add', 'src/field.ts']);
      git(harness.tree, ['commit', '-m', 'feat: the field']);
      git(harness.tree, ['push', 'origin', feature]);
      const clone = join(harness.app.root, 'demo');
      git(clone, ['switch', 'main']);
      mkdirSync(join(clone, dirname(testFile)), { recursive: true });
      writeFileSync(join(clone, testFile), 'export {};\n');
      git(clone, ['add', testFile]);
      git(clone, ['commit', '-m', 'test: login page']);
      git(clone, ['push', 'origin', 'main']);
      git(clone, ['switch', 'holder']);
      harness.host.ci.failBranch(feature, `FAIL ${testFile}\n  Cannot find module '../page'\n`);
    });

    beforeAll(async () => {
      // The waits of this hook count from here, not from an earlier test or the load of the module.
      markTestStart();
      const gate = holdEnds(blocks, ROUND_REVIEWERS);
      watchLaunches(harness, blocks, key, events, ROUND_REVIEWERS);
      await compareHeldRound(harness, key, gate, harness.app.pipeline.runThrough(key), events, 'round held');
      for (let pass = 0; pass < 5; pass += 1) {
        await harness.tick();
        await harness.app.settled();
      }
      await at(harness, key, events, 'waiting on the merge');
    });

    it('each event reads as the page shows it', async () => {
      await at(harness, key, events, 'after the rebase');
      // While the marking call is held the pipeline claims the run, so today's page reads it running and the stored rows read
      // waiting: the heldRunKeepsStored sentence names it.
      expect(classified(events)).toEqual([
        'after the rebase | waitedReadsWaited | visit pipeline returned -> waiting',
        'launch implement | barFromStatuses | bar {"done":6,"running":1,"waiting":6,"blocked":0} -> {"done":11,"running":1,"waiting":1,"blocked":0}',
        'launch implement | waitedReadsWaited | visit pipeline returned -> waiting',
        'launch plan | waitedReadsWaited | visit pipeline returned -> waiting',
        'marked again | barFromStatuses | bar {"done":8,"running":1,"waiting":4,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}',
        'marked again | heldRunKeepsStored | board checks running -> waiting',
        'marked again | heldRunKeepsStored | panel heading running -> waiting',
        'marked again | waitedReadsWaited | outcome pipeline sent work back → implement -> waited',
        'marked again | waitedReadsWaited | visit pipeline returned -> waiting',
        'round held | barFromStatuses | bar {"done":9,"running":1,"waiting":3,"blocked":0} -> {"done":9,"running":0,"waiting":4,"blocked":0}',
        'waiting on the merge | waitedReadsWaited | visit pipeline returned -> waiting',
      ]);
      jest.restoreAllMocks();
    });
  });
});
