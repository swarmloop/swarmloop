import {
  NEEDS_ANSWERS,
  REASON,
  type LimitState,
  type StateIcon,
  type StateReason,
  type StateTone,
} from '../reasons/reason-words';

export { NEEDS_ANSWERS, REASON };
export type { LimitState, StateIcon, StateReason, StateTone };

/** The five states of a run: one step works, it waits for one thing, a person stopped it, it is done, or it failed. */
export const RUN_STATES = ['working', 'waiting', 'stopped', 'done', 'failed'] as const;
export type RunState = (typeof RUN_STATES)[number];

/** How a done run ended. It is null in every other state. */
export type RunOutcome = 'merged' | 'closed' | 'skipped';

/** `pending` is what the plan writes; every reader sees it as `waiting`. `green`: the subtask is done, its merge request into the feature branch has green CI. */
export type SubtaskStatus = 'pending' | 'waiting' | 'running' | 'green' | 'merged' | 'blocked' | 'skipped';

/** What a person may ask of a run in its state. The server decides, the dashboard follows. */
export type RunAction = 'resume' | 'replay' | 'rebase' | 'stop' | 'answer';

/** Where one repository's merge request was merged, by whom and when. */
export interface MergedFact {
  sha: string | null;
  by: string | null;
  at: string;
  /** The page of the merge commit on the host, when it can be told from the request's url. */
  url: string | null;
}

/** How a done run's merge requests ended: all merged (by repository), or one closed without a merge. */
export type MergeOutcome =
  { merged: Record<string, MergedFact> } | { closed: { repo: string; by: string | null; at: string } };

/** What a step says when it waits for the planner's answer to its question. */
export const ASKS_PLANNER_WORDS = 'is waiting for the planner';

/** What every command on a skipped task's run is refused with. */
export const SKIPPED_NOTE = 'this task was skipped';

/** What a stopped step says. It also tells a stopped block from the others when only the error text is known. */
export const STOP_NOTE = 'Stopped by request. Commits, pushes and merge requests stay: Stop is not a rollback.';

/** True for the text a stopped step ends with. */
export function isStopNote(text: string): boolean {
  return text.includes(STOP_NOTE);
}
