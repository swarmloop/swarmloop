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
  /** The slugs of the tasks saved. */
  tasks: string[];
  /** The slugs of the tasks deleted. */
  removedTasks: string[];
  /** The numbers of the milestones changed. */
  milestones: number[];
  /** How many decisions were added. */
  decisions: number;
  requirements: boolean;
  /** How many events were added. */
  events: number;
}
