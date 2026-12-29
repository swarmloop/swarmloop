import 'reflect-metadata';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { CODE_REVIEWERS } from '../contract/steps/steps';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { createFlowHarness } from './flow-harness';
import { assertInvariants } from './flow-invariants';
import { DEFAULT_RESEARCH, PLAN_CHANGE, BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { remember } from './runs.spec-helpers';

const KEY = 'PROJ-880';

const block = (value: unknown): ScriptedAnswer => ({ block: value });

/** The second place of the live agent log: research names it, and a plan joins it or keeps it apart. */
const SECOND_PLACE = { file: 'live-log.ts', symbol: 'tail' };

/** Research names two mechanisms: one the code has, with a second place that does the same job, and one it lacks, which the map must give an architecture file for. */
const RESEARCH = block({
  ...DEFAULT_RESEARCH,
  mechanisms: [
    {
      name: 'live agent log',
      owner: ['step-documents.tsx'],
      rule: 'one stream of the log',
      reuse: [],
      also: [SECOND_PLACE],
      new: false,
    },
    { name: 'run eta', owner: [], rule: 'stored once per run', reuse: [], new: true, why: 'no owner stores it' },
  ],
});

/** A plan of two items, each naming the mechanism it works in. The second item lists the architecture map. */
const planNaming = (
  mechanism: string[],
  show = 'show the log - files: step-documents.tsx - proof: step-documents.spec.ts',
  more: Record<string, unknown> = {},
) =>
  block({
    summary: ['planned the change'],
    change: PLAN_CHANGE,
    plan: [show, 'store the eta - files: ARCHITECTURE.md - proof: plan.spec.ts'],
    covers: [['R1'], ['R1']],
    mechanism,
    ...more,
  });

const KEPT_APART = { apart: [{ file: SECOND_PLACE.file, why: 'the tail of the log is another job' }] };

/** Runs the flow with these plan answers, and gives back the flow, the run repository and the prompts of each step. */
async function runFlow(plan: ScriptedAnswer[]) {
  const blocks = new BlockAgentRunner({ research: [RESEARCH], plan });
  const flow = await createFlowHarness(KEY, {
    blocks,
    realImplement: 'all',
    realReview: true,
    implementCommits: true,
  });
  const runs = flow.app.app.get(RunRepository);
  await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
  mkdirSync(join(flow.app.root, 'worktrees', KEY, 'demo'), { recursive: true });
  await flow.app.pipeline.runThrough(KEY, { auto: true });
  return { flow, runs, launches: (step: string) => blocks.prompts.filter((launch) => launch.step === step) };
}

describe('the mechanisms research names reach every later step, and a plan that leaves a second place out is sent back', () => {
  it('refuses a plan that names an unlisted mechanism and leaves the second place out, then carries the places into every step', async () => {
    const { flow, runs, launches } = await runFlow([
      planNaming(['other path', 'run eta']),
      planNaming(['live agent log', 'run eta'], undefined, KEPT_APART),
    ]);

    const plans = launches('plan');
    expect(plans).toHaveLength(2);
    expect(plans[0].prompt).toContain('Mechanisms:\n- live agent log');
    expect(plans[1].prompt).toContain('plan item 1 names "other path", which the Mechanisms section does not list');
    expect(plans[1].prompt).toContain('live agent log has a second place, live-log.ts tail');
    const steps = [
      'plan',
      'plan-improve',
      'implement',
      ...['requirements', ...CODE_REVIEWERS].map((name) => `code-review-${name}`),
    ];
    for (const step of steps) {
      expect(launches(step)[0].prompt).toContain('also done in live-log.ts tail');
    }
    expect(launches('implement')[0].prompt).toContain('the tail of the log is another job');
    expect(launches('code-review-code')[0].prompt).toContain(
      'Kept apart by the plan:\n- live-log.ts: the tail of the log is another job',
    );
    expect((await runs.findRun(KEY))?.currentStep).toBe('done');
    await assertInvariants(flow.app);
  });

  it('goes on with one plan launch when the first plan joins the second place', async () => {
    const { flow, runs, launches } = await runFlow([
      planNaming(
        ['live agent log', 'run eta'],
        'show the log - files: step-documents.tsx, live-log.ts - proof: step-documents.spec.ts',
      ),
    ]);

    expect(launches('plan')).toHaveLength(1);
    expect((await runs.findRun(KEY))?.currentStep).toBe('done');
    await assertInvariants(flow.app);
  });
});
