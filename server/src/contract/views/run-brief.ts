import type { PlanRevision } from '../backlog/plan-chat';
import type { RequirementsView } from '../documents/requirements-view';

/** A run another run depends on, or is needed by, as a chip that links to it. */
export interface RunDependencyChip {
  /** The run's key. */
  key: string;
  /** The task id the run carries, such as `f95`. */
  slug: string;
  /** The run's task is merged or skipped. */
  merged: boolean;
}

/** The brief of a run: what it was asked to do, and what a person added later. */
export interface RunBrief {
  /** The prompt the run started with, or the task's description while the run is planned. */
  text: string;
  /** The run is planned: it has not started and its brief can still change. */
  planned: boolean;
  /** The instructions a person added later, oldest first, with their time and author (null when not recorded). */
  instructions: { text: string; at: string; by: string | null }[];
  /** The backlog task this run is, with the task's revision; null for any other run. */
  task: { backlog: string; slug: string; revision: number } | null;
  /** The planner's last change of the description of a planned run; null when it made none. */
  plannerChange: { before: string; after: string; at: string } | null;
}

/** One decision of the contract's log, in words. The ids are for a tooltip, never for visible text. */
export interface DecisionView {
  /** The task's title, or `Plan` for a line the server wrote with no task. */
  task: string;
  /** ISO time; null when none was stored. */
  at: string | null;
  /** The decision in words, without the item id prefix. */
  text: string;
  /** The task's id; '' when none. */
  taskId: string;
  /** The contract item id the decision names; null when none. */
  item: string | null;
}

/** What the Brief & plan tab reads: the brief, the plan it was made into, its latest revision and, for an epic, the contract's decisions. */
export interface RunBriefView {
  brief: RunBrief;
  /** The latest requirements document, read for a person; null when the run has none yet. */
  requirements: RequirementsView | null;
  /** The latest revision of the plan chat's plan; null when there is none. */
  planRevision: PlanRevision | null;
  /** Empty unless the run is an epic. */
  decisions: DecisionView[];
}
