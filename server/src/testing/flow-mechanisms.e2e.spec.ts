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

/** Research names two mechanisms: one the code has, and one it lacks, which the map must give an architecture file for. */
const RESEARCH = block({
  ...DEFAULT_RESEARCH,
  mechanisms: [
    { name: 'live agent log', owner: ['step-documents.tsx'], rule: 'one stream of the log', reuse: [], new: false },
    { name: 'run eta', owner: [], rule: 'stored once per run', reuse: [], new: true, why: 'no owner stores it' },
  ],
});

/** A plan of two items, each naming the mechanism it works in. The second item lists the architecture map. */
const planNaming = (mechanism: string[]) =>
  block({
    summary: ['planned the change'],
    change: PLAN_CHANGE,
    plan: [
      'show the log - files: step-documents.tsx - proof: step-documents.spec.ts',
      'store the eta - files: ARCHITECTURE.md - proof: plan.spec.ts',
    ],
    covers: [['R1'], ['R1']],
    mechanism,
  });

describe('the mechanisms research names reach every later step, and a plan that names an unlisted one is sent back', () => {
  it('refuses the first plan, then carries the list into the plan, implement and every reviewer', async () => {
    const blocks = new BlockAgentRunner({
      research: [RESEARCH],
      plan: [planNaming(['other path', 'run eta']), planNaming(['live agent log', 'run eta'])],
    });
    const flow = await createFlowHarness(KEY, {
      blocks,
      realImplement: 'all',
      realReview: true,
      implementCommits: true,
    });
    const runs = flow.app.app.get(RunRepository);
    await remember(runs, flow.app.app.get(DocumentRepository), KEY, 'research', 'waiting');
    mkdirSync(join(flow.app.root, 'worktrees', KEY, 'demo'), { recursive: true });
    const launches = (step: string) => blocks.prompts.filter((launch) => launch.step === step);

    await flow.app.pipeline.runThrough(KEY, { auto: true });

    const plans = launches('plan');
    expect(plans).toHaveLength(2);
    expect(plans[0].prompt).toContain('Mechanisms:\n- live agent log');
    expect(plans[1].prompt).toContain('plan item 1 names "other path", which the Mechanisms section does not list');
    expect(launches('implement')[0].prompt).toContain('Mechanisms:\n- live agent log');
    for (const name of ['requirements', ...CODE_REVIEWERS]) {
      expect(launches(`code-review-${name}`)[0].prompt).toContain('Mechanisms:\n- live agent log');
    }
    expect((await runs.findRun(KEY))?.currentStep).toBe('done');
    await assertInvariants(flow.app);
  });
});
