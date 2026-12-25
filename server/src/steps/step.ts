import type { PipelineResult, StepOptions } from '../core/errors/pipeline-result';
import type { StepName } from '../contract/steps/steps';
import type { RunEntity } from '../history/entities';
import type { SwarmloopEnv } from '../config/env/env';
import type { StepCapabilities, StepDescriptor } from './contract/step-contract';

export type StepSnapshot = (run: RunEntity, step: StepName) => Promise<void>;

export interface Step {
  readonly name: StepName;
  readonly usesModel: boolean;
  /** Whether a start of the run launches an agent. Without it, `usesModel` says. */
  launchesAgent?(key: string): Promise<boolean>;
  readonly capabilities: StepCapabilities;
  describe(env: SwarmloopEnv): StepDescriptor;
  missingInput(key: string, options: StepOptions): Promise<string | null>;
  execute(key: string, options: StepOptions, snapshot?: StepSnapshot): Promise<PipelineResult>;
}
