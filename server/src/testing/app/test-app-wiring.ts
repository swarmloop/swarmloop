import type { TestingModule } from '@nestjs/testing';
import { AGENT_RUNNER } from '../../agent/run/runner';
import { STEPS, type StepName } from '../../contract/steps/steps';
import { isEpic } from '../../contract/steps/subtask';
import type { StepOptions } from '../../core/errors/pipeline-result';
import { RunRepository } from '../../history/runs/run.repository';
import { ResearchStep } from '../../steps/research/research.step';
import { PlanStep } from '../../steps/plan/plan.step';
import { PlanImproveStep } from '../../steps/plan-improve/plan-improve.step';
import { ImplementStep } from '../../steps/implement/implement.step';
import { ImplementImproveStep } from '../../steps/implement/improve.step';
import { CodeReviewStep } from '../../steps/code-review/code-review.step';
import { MergeRequestStep } from '../../steps/merge-request/merge-request.step';
import { PipelineStep } from '../../steps/pipeline/pipeline.step';
import type { Step, StepSnapshot } from '../../steps/step';
import { StepKernel } from '../../steps/step-kernel';
import { ScriptedStep, seededStep, type FakeCodeHost } from '../test-app-steps';
import { realStep } from './real-steps';

/** The fields of the app's options that the step wiring reads; the app's options satisfy it. */
interface WiringOptions {
  realSteps?: StepName[];
  realImplement?: boolean | 'all';
  realReview?: boolean;
  realHost?: boolean;
  preparedHost?: boolean;
}

/** Fills the step registry: scripted steps first, then the real ones this app is set to run. */
export function wireSteps(
  module: TestingModule,
  steps: Map<StepName, Step>,
  options: WiringOptions,
  root: string,
  codeHost: FakeCodeHost,
): void {
  for (const name of STEPS) {
    if (name === 'done') continue;
    steps.set(
      name,
      new ScriptedStep(name, module.get(StepKernel), module.get(AGENT_RUNNER), codeHost, options.preparedHost),
    );
  }

  for (const name of options.realSteps ?? []) steps.set(name, realStep(module, name));

  // Research, plan and plan-improve are always the real steps, answered in blocks.
  for (const [name, real] of [
    ['research', module.get(ResearchStep)],
    ['plan', module.get(PlanStep)],
    ['plan-improve', module.get(PlanImproveStep)],
  ] as const) {
    steps.set(name, seededStep(real, module, root));
  }

  wireImplement(module, steps, options.realImplement ?? 'all');

  if (options.realReview ?? true) {
    steps.set('code-review', module.get(CodeReviewStep));
  }

  if (options.realHost) {
    steps.set('merge-request', module.get(MergeRequestStep));
    steps.set('pipeline', module.get(PipelineStep));
  }
}

/** The implement steps: real for every run, real for split parents only, or scripted. */
function wireImplement(module: TestingModule, steps: Map<StepName, Step>, realImplement: boolean | 'all'): void {
  if (realImplement === 'all') {
    steps.set('implement', module.get(ImplementStep));
    steps.set('implement-improve', module.get(ImplementImproveStep));
  } else if (realImplement) {
    // Only a split run takes the real step, so the runs of its subtasks go through the scripted one.
    const real = module.get(ImplementStep);
    const scripted = steps.get('implement') as Step;
    const runs = module.get(RunRepository);
    steps.set(
      'implement',
      Object.create(scripted, {
        execute: {
          value: async (key: string, stepOptions: StepOptions, snapshot?: StepSnapshot) => {
            const run = await runs.findRun(key);
            return (run && isEpic(run) ? real : scripted).execute(key, stepOptions, snapshot);
          },
        },
      }) as Step,
    );
  }
}
