import type { RunEta } from './eta';
import type { StepProgress } from './run-progress';
import type { MergeOutcome, RunOutcome, RunState, StateReason } from '../states/run-state';
import type { SubtaskStatus } from '../steps/subtask';
import type { RunBacklog } from '../backlog/backlog';

/** A pass that failed: `message` is the text it ends with (a run's step failure reads `step failed: <first line> (<id>)`), `errorId` its id in the server log, `since` an ISO time. */
export interface LastPassFailure {
  message: string;
  errorId: string;
  since: string;
}

export interface RunSummary {
  key: string;
  name: string;
  /** A short title for a person: at most 70 characters, no markdown. */
  title: string;
  /** A rough estimate of the time left; absent when the run has none. */
  eta?: RunEta;
  status: string;
  currentStep: string;
  createdAt: string;
  updatedAt: string;
  stepStartedAt: string | null;
  /** When the run reached done or failed; absent until then. */
  endedAt?: string;
  /** The flow's steps by state, for the step bar; absent for an epic. */
  steps?: StepProgress;
  durationMs: number;
  usd: number;
  /** Set on a done run whose merge requests were merged or closed. */
  merge?: MergeOutcome;
  /** Set on a subtask only: the key of its parent run and its task id. */
  parentKey?: string;
  taskId?: string;
  /** Set on a run a backlog task holds: the backlog and its milestone. */
  backlog?: RunBacklog;
  /** Set on a done subtask the parent has not merged yet: what the merge waits for, when it waits for something. */
  mergeWait?: string;
  /** Set on a run with subtask runs only: its own cost plus its subtasks', and the wall clock from its start to its end. */
  epic?: { usd: number; durationMs: number };
  /** The honest state of the run, the same word the run page shows. */
  state: RunState;
  /** Why the run is in that state: the limit, the outage or the block. Null when there is nothing to add. */
  stateReason: StateReason | null;
  /** How a done run ended. Null in every other state. */
  outcome: RunOutcome | null;
  /** Set on a subtask whose task is in its parent's plan: its place in the plan and its live status. */
  task?: { index: number; status: SubtaskStatus };
  /** Set on an epic (a run with subtask runs) and on a run whose plan has tasks: how many tasks of the whole plan show each status. */
  taskCounts?: Partial<Record<SubtaskStatus, number>>;
  /** Set on an epic: one of its subtask runs needs a person or has failed, so its group opens by itself. */
  tasksNeedLook?: boolean;
  /** Set while the run's last pass failed; null or absent when it did not. */
  lastPassFailure?: LastPassFailure | null;
}

export interface RunsView {
  runs: RunSummary[];
}

export interface RunRef {
  key: string;
  status: string;
}
