import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { PlanResult, planFor } from '../../agent-result/definitions/plan/plan';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { Artifact } from '../contract/artifact';
import type { ARTIFACTS } from '../contract/artifacts';
import type { StarterExchange } from '../shared/starters/starter-exchange';
import type { ApprovedLook } from '../shared/screens/approved-looks';
import type { CheckedPages } from '../shared/screens/page-write';
import type { DrawingRecord } from './drawings/approved-drawings';
import type { DrawnPicture } from './drawings/draw';
import type { PlanChatLog } from '../../contract/backlog/plan-chat';
import type { splitLimits } from './tasks';

type Value<A> = A extends Artifact<infer T> ? T : never;

/** What an earlier step and the person left for the plan: open questions, their answers and the last results. */
export interface PlanReads {
  questions: string;
  answers: string;
  researched: Value<typeof ARTIFACTS.researchResult> | null;
  planned: Value<typeof ARTIFACTS.planResult> | null;
  /** The run's plan chat, read once for the visit; an empty log without a plan chat. */
  chat: () => Promise<PlanChatLog>;
}

/** What one plan visit is built from: the repos, the prompt sections, the chat it resumes and the split limits. */
export interface PlanVisit {
  names: string[];
  /** The names of the run's own repositories that are read only: a plan may not change their files. */
  readOnly: string[];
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
  /** The words that say which version of the screens the environment was read from. */
  version?: string;
  /** The names of the pages the run's brief asks to check, from research; none when it asks for none. */
  checkPages: string[];
  /** The stored checked pages of the run and the screens' page names, read once for the visit. */
  pages: CheckedPages;
  /** The approved looks the run's stored plan holds: a take-off of their pages is refused. */
  looks: ApprovedLook[];
  /** The pages the plan draws, and the page as it is now that each drawing starts from. */
  drawing: { pages: string[]; baseline: { paths: string[]; failure: string | null } };
  /** The drawings of the stored plan results and the pages an epic holds a look of, read on first use and kept for the visit. */
  drawingRecord: () => Promise<DrawingRecord>;
  /** The plan role's instructions, the same for every launch in the plan chat. */
  instructionsFor: (runtime: RuntimeName) => string;
  /** The number of this plan visit as text, the round of its images. */
  round: string;
}

/** The answer of the first launch and what the later checks need from it. */
export interface PlanLaunch {
  /** The final result, with the drawings the visit kept on it. */
  result: PlanResult;
  check: (value: unknown) => string[] | Promise<string[]>;
  exchange: StarterExchange;
  /** The plan's instructions the first launch had, which a later launch of the visit's chat carries too. */
  instructionsFor: (runtime: RuntimeName) => string;
  /** The latest picture of each page and state the checks drew, with its renders; none for a project without screens. */
  drawn: () => DrawnPicture[];
}
