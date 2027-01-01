import type { RunEta, RunKind } from '../contract/views/eta';
import type { RunState, StateReason, SubtaskStatus } from '../contract/states/run-state';

/** A stretch the run was not working on its own. `to` is null while the stretch is open. Times are ISO 8601. */
export interface Wait {
  from: string;
  to: string | null;
}

/** What the estimator learns from one run: its times, its step entries and its waits. */
export interface FinishedRunInput {
  lastFinishedAt: string | null;
  mergedAt: string | null;
  parentRunId: string | null;
  epicAt: string | null;
  /** Every entry into a step, in any order; a step entered again appears again. */
  entries: { step: string; startedAt: string; finishedAt: string }[];
  waits: Wait[];
}

/**
 * For one kind of run: the sorted working times of the earlier runs from their first entry into each step to their end,
 * and the median working time of one visit per step.
 */
export interface KindNumbers {
  steps: Record<string, number[]>;
  visits: Record<string, number>;
}

/** The work that has not started and is measured by a median: a part of an epic, or a task of a milestone. */
export type UnstartedKind = 'part' | 'task';

/**
 * The step numbers of one table: each kind of run's numbers, and the median working time of a whole run that has not
 * started, of the subtasks (`part`) and of the plain and epic runs taken together (`task`); null while there is no history.
 */
export type EtaTable = Record<RunKind, KindNumbers> & { unstarted: Record<UnstartedKind, number | null> };

/** A run that has not ended, as the estimate reads it. */
export interface LiveRun {
  kind: RunKind;
  state: RunState;
  reason: StateReason | null;
  currentStep: string;
  /** When the current visit of the step began. */
  stepStartedAt: string | null;
  /** When the run first entered its current step; the samples of the step are measured from there. */
  stepEnteredAt: string | null;
  waits: Wait[];
  /** The steps the run's open relaunch still has to run. Missing when no relaunch is open. */
  relaunch?: string[];
}

/** One task of an epic: its status, its dependencies and the estimate of its own run once it has one. */
export interface TaskInput {
  id: string;
  status: SubtaskStatus;
  depends: string[];
  eta?: RunEta;
}
