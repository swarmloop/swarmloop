/** What changed in a run, one per event; the live side redoes only what it touches. */
export type LiveChange =
  /** A run row was written: the columns it wrote. */
  | { kind: 'run'; key: string; columns: readonly string[] }
  /** A document of a run was stored: its kind. */
  | { kind: 'document'; key: string; document: string }
  /** A visit of a step was stored. */
  | { kind: 'visit'; key: string; step: string }
  /** A loop row of the run was written. */
  | { kind: 'loop'; key: string }
  /** A review round of a step was opened or settled. */
  | { kind: 'review-round'; key: string; step: string }
  /** A check of a step started, ended or took a new figure. */
  | { kind: 'check'; key: string; step: string }
  /** An agent of a step started, ended or took a new figure. */
  | { kind: 'agent'; key: string; step: string }
  /** The run and its rows are gone. */
  | { kind: 'removed'; key: string }
  /** The label of the run's backlog task changed. */
  | { kind: 'label'; key: string };

/** What one backlog transaction wrote to one backlog. */
export interface BacklogChange {
  backlog: string;
  /** The backlog's paused flag, repositories or merge mode changed. */
  own: boolean;
  /** The backlog's merge mode changed: it decides which green tasks wait for an OK. */
  mergeMode: boolean;
  /** The slugs of the tasks saved. */
  tasks: string[];
  /** The slugs of the tasks whose description a write changed, new tasks included. */
  descriptions: string[];
  /** The slugs of the tasks deleted. */
  removedTasks: string[];
  /** The numbers of the milestones changed, and of the milestones a saved or deleted task was in or moved from. */
  milestones: number[];
  /** How many decisions were added. */
  decisions: number;
  requirements: boolean;
  /** How many events were added. */
  events: number;
}

/** A change that wrote nothing to the backlog yet. */
export function emptyChange(backlog: string): BacklogChange {
  return {
    backlog,
    own: false,
    mergeMode: false,
    tasks: [],
    descriptions: [],
    removedTasks: [],
    milestones: [],
    decisions: 0,
    requirements: false,
    events: 0,
  };
}

/** True for the change of an in-flight spend: it writes the run's cost alone, and no stored figure moves with it. */
export function isSpendOnly(change: LiveChange): boolean {
  return change.kind === 'run' && change.columns.length > 0 && change.columns.every((column) => column === 'spentUsd');
}
