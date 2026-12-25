import type { InputSpec } from '../contract/step-contract';
import { instructionsInput, lateInput, REQUIREMENTS_INPUT } from '../agent-step';
import { ARTIFACTS } from '../contract/artifacts';

export const INPUTS = {
  requirements: REQUIREMENTS_INPUT,
  planResult: lateInput(ARTIFACTS.planResult),
  planImproveResult: lateInput(ARTIFACTS.planImproveResult),
  // Shown as an input card of the window; the prompt does not carry the coverage.
  requirementCoverage: { artifact: ARTIFACTS.requirementCoverage, need: 'optional' },
  researchResult: lateInput(ARTIFACTS.researchResult),
  mechanisms: lateInput(ARTIFACTS.mechanisms),
  implementationResult: lateInput(ARTIFACTS.implementationResult),
  implementationImproveResult: lateInput(ARTIFACTS.implementationImproveResult),
  answeredQuestions: lateInput(ARTIFACTS.answeredQuestions),
  returns: lateInput(ARTIFACTS.issues),
  checksTree: lateInput(ARTIFACTS.checksTree),
  checkPages: lateInput(ARTIFACTS.checkPages),
  repos: lateInput(ARTIFACTS.repos),
  rebaseConflict: lateInput(ARTIFACTS.rebaseConflict),
  addedRepos: lateInput(ARTIFACTS.addedRepos),
  pipelineRef: lateInput(ARTIFACTS.pipelineRef),
  instructions: instructionsInput('implement'),
} as const satisfies InputSpec;
