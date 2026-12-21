import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { PlanMockup, PlanResult, planFor } from '../../agent-result/definitions/plan/plan';
import type { RunImageView } from '../../contract/documents/run-files';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { Artifact } from '../contract/artifact';
import type { ARTIFACTS } from '../contract/artifacts';
import type { DesignRules } from '../shared/git-work/project-rules';
import type { StarterExchange } from '../shared/starters/starter-exchange';
import type { splitLimits } from './tasks';

type Value<A> = A extends Artifact<infer T> ? T : never;

/** What an earlier step and the person left for the plan: open questions, their answers and the last results. */
export interface PlanReads {
  questions: string;
  answers: string;
  researched: Value<typeof ARTIFACTS.researchResult> | null;
  planned: Value<typeof ARTIFACTS.planResult> | null;
}

/** What one plan visit is built from: the repos, the prompt sections, the chat it resumes and the split limits. */
export interface PlanVisit {
  names: string[];
  mounts: SandboxMount[];
  impact: string | null;
  /** The mechanisms research named, the list the plan's mechanism check reads; [] when it named none. */
  mechanisms: Mechanism[];
  /** The rendered Mechanisms section, or null when research named none. */
  mechanismsText: string | null;
  sections: { heading: string; body: string }[];
  session: { runtime: RuntimeName; chat: { chatId: string | null } | null; received: string | null; goesOn: boolean };
  limits: ReturnType<typeof splitLimits>;
  added: string | null;
  list: Value<typeof ARTIFACTS.requirementList> | null;
  subtask: boolean;
  asked: ReturnType<typeof planFor>;
  /** The project's environment, when it names screens. */
  environment: EnvironmentConfig | undefined;
  /** The names of the pages the run's brief asks to check, from research; none when it asks for none. */
  checkPages: string[];
  /** The design rules of each repository that has them, by mount. */
  design: (DesignRules | null)[];
  /** The number of this plan visit as text, the round of its images. */
  round: string;
}

/** A mockup of a result that was written and rendered, with the pictures of it. */
export interface DrawnMockup {
  mockup: PlanMockup;
  images: RunImageView[];
}

/** The answer of the first launch and what the later checks need from it. */
export interface PlanLaunch {
  result: PlanResult;
  check: (value: unknown) => string[] | Promise<string[]>;
  exchange: StarterExchange;
  /** The mockups the last check drew, with their pictures; none for a project without screens. */
  drawn: () => DrawnMockup[];
}
