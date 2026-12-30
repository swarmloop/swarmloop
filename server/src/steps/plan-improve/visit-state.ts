import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { Mechanism } from '../../agent-result/definitions/plan/mechanisms';
import type { Subtask } from '../../contract/steps/subtask';
import type { Requirement } from '../../contract/documents/requirement-list';
import type { RuntimeName } from '../../integrations/agent-runtime/runtime-name';
import type { PlanFields } from '../../integrations/requirements-source/requirements-record';
import type { KeepLine } from '../shared/prompts/keep-lines';
import type { TaskLimits } from '../plan/tasks';
import type { ApprovedLook } from '../shared/screens/approved-looks';
import type { CheckedPages } from '../shared/screens/page-changes';

/** What a plan-improve visit is built from: the stored plan, its split tasks, the repos and the chat it resumes. */
export interface ImproveStart {
  plan: PlanFields;
  names: string[];
  /** The names of the run's own repositories that are read only, which a task not started may not change the files of. */
  readOnly: string[];
  mounts: SandboxMount[];
  prior: string | null;
  runtime: RuntimeName;
  continued: { chatId: string | null; resultName?: string | null } | null;
  impact: string | null;
  /** The mechanisms research named, the list the plan-improve check reads; [] when it named none. */
  mechanisms: Mechanism[];
  /** The rendered Mechanisms section, or null when research named none. */
  mechanismsText: string | null;
  limits: TaskLimits & { maySplit: boolean };
  tasks: Subtask[];
  contract: string;
  keep: KeepLine[];
  list: Requirement[] | null;
  /** The checked pages of the run and whether a visit offers page changes, read once for the visit. */
  pages: CheckedPages;
  /** The approved looks that keep their pages checked; none when the visit offers no page change. */
  looks: ApprovedLook[];
}
