import type { RunOutcome, RunState, StateReason } from '../states/run-state';
import type { AttachmentRef } from '../documents/attachments';
import type { SubtaskStatus } from '../steps/subtask';

/** How many of a backlog's newest events its page shows. */
export const BACKLOG_EVENTS_SHOWN = 50;

/** `green` merges a task on green; `ok` waits for the owner. */
export type MergeMode = 'green' | 'ok';
export type MilestoneStatus = 'proposed' | 'queued' | 'active' | 'accepted';
export type RequirementStatus = 'open' | 'ready' | 'closed';
export type TaskMadeBy = 'person' | 'planner';
/** The `via` fact of an action event that a backlog planner turn made. */
export const PLANNER_VIA = 'the planner';
export type BacklogEventKind =
  | 'task-merged'
  | 'run-needs-person'
  | 'run-asks-planner'
  | 'run-done-without-request'
  | 'merge-refused'
  | 'rebase-refused'
  | 'main-red'
  | 'main-green'
  | 'environment-broken'
  | 'flaky-check'
  | 'run-chat'
  | 'requirement-ready'
  | 'milestone-ready'
  | 'tasks-need-files'
  | 'command-refused'
  | 'action';

/** Where a run comes from: the backlog and the milestone number (none for a backlog item), and the slug of the task the run is. */
export interface RunBacklog {
  name: string;
  milestone: number | null;
  /** The slug of the backlog task the run is. Absent for a run that is no task. */
  task?: string;
}

/** The label of a run's backlog, like `swarmloop · M3`. */
export function backlogLine(label: RunBacklog): string {
  return label.milestone === null ? label.name : `${label.name} · M${label.milestone}`;
}

/** What a milestone cost: its tasks' runs and the planner turns that ran while it was active, in dollars. */
export interface BacklogMilestoneCost {
  usd: number;
  tasksUsd: number;
  plannerUsd: number;
}

export interface BacklogMilestoneView {
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
  /** The number of the milestone whose acceptance starts this queued one; null when it is not queued. */
  queuedAfter: number | null;
  /** The time left for its open tasks in milliseconds; null when none is open or one waits for a person. */
  etaMs: number | null;
  /** Its tasks' spend (subtasks included) and the planner turns stored with it; no task's cost includes a turn. */
  cost: BacklogMilestoneCost;
}

interface BacklogRequirementView {
  ref: string;
  milestone: number;
  text: string;
  status: RequirementStatus;
  /** The slugs of the merged tasks that closed it; empty for a requirement that is not closed or was closed by hand. */
  closedBy: string[];
}

/** A subtask of a task's run, as the board lists it under the task. */
export interface BacklogSubtaskView {
  title: string;
  state: RunState;
  step: string | null;
  runKey: string;
  usd: number;
  elapsedMs: number;
}

export interface BacklogTaskView {
  /** The key of the task's run, from the moment the task is added. */
  key: string;
  slug: string;
  title: string;
  /** The refs of the requirements it covers. */
  covers: string[];
  /** The slugs of the tasks it waits for. */
  depends: string[];
  /** Every file the task changes, docs included. */
  files: string[];
  milestone: number | null;
  status: SubtaskStatus;
  /** What the task waits for, in words. */
  note: string;
  runKey: string | null;
  /** The run's own state from its row; null when the task has no run or the server does not know its key. */
  run: { state: RunState; stateReason: StateReason | null; outcome: RunOutcome | null } | null;
  /** True while the task is green and waits for the owner's OK to merge. */
  waitsForOk: boolean;
  repositories: string[];
  /** The merged commit of each repository that is merged. */
  merged: Record<string, string>;
  /** How many changes the task has had; a change names the one it read and a stale one is refused. */
  revision: number;
  /** The files the task carries into its run. */
  attachments: AttachmentRef[];
  /** Its place among the tasks of its group. */
  position: number;
  /** The step its run is in; null until the run has started. */
  step: string | null;
  /** What its run and its subtasks' runs cost; no planner turn is in it. */
  usd: number;
  /** How long its run has been going, or took once done; 0 until it starts. */
  elapsedMs: number;
  /** The time left for its run in milliseconds; null when it has ended, waits for a person or has not started. */
  etaMs: number | null;
  /** The merge requests of its run. */
  mergeRequests: string[];
  /** How many subtasks its run has in each status; empty when it has not split. */
  subtaskCounts: Partial<Record<SubtaskStatus, number>>;
}

/** What an opened task adds to its row: its description, read once when the task opens. */
export interface BacklogTaskDetail {
  slug: string;
  /** The revision the description was read at. */
  revision: number;
  /** What the task is to do, as markdown. */
  description: string;
}

export interface BacklogDecisionView {
  text: string;
  who: string;
  at: string;
}

interface BacklogEventView {
  kind: BacklogEventKind;
  facts: Record<string, string>;
  at: string;
}

/** What the queries route answers for one backlog. */
export interface BacklogView {
  name: string;
  owner: string;
  repositories: string[];
  mergeMode: MergeMode;
  paused: boolean;
  milestones: BacklogMilestoneView[];
  requirements: BacklogRequirementView[];
  tasks: BacklogTaskView[];
  /** How many decisions it has; the list is read when its section opens. */
  decisionCount: number;
  events: BacklogEventView[];
}

/** The active milestone of a backlog as the list shows it: its settled and all tasks, its money and its time left. */
export interface ActiveMilestoneSummary {
  number: number;
  /** Its tasks that are merged or skipped. */
  settled: number;
  /** All its tasks. */
  total: number;
  /** What it cost so far, as `BacklogMilestoneCost.usd`: its tasks' spend and its planner turns. */
  usd: number;
  /** The time left as `BacklogMilestoneView.etaMs`; null when none is open or one waits for a person. */
  etaMs: number | null;
}

/** What the list route answers for one backlog: a few aggregate figures, never the whole view. */
export interface BacklogSummary {
  name: string;
  repositories: string[];
  mergeMode: MergeMode;
  paused: boolean;
  milestones: Pick<BacklogMilestoneView, 'number' | 'title' | 'status'>[];
  /** The milestone that is active; null when none is. */
  active: ActiveMilestoneSummary | null;
  /** When the backlog last changed, as an ISO time. */
  changedAt: string;
  /** When the newest message of the backlog's planner chat was written, as an ISO time; null when it has none. */
  lastMessageAt: string | null;
}
