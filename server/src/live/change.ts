/** The run row a write stored, which the live side only carries on: the writer's own entity, so what hears it reads it again for nothing. */
export interface StoredRunRow {
  readonly id: number;
  readonly key: string;
}

/** What changed in a run, one per event; the live side redoes only what it touches. */
export type LiveChange =
  /** A run row was written: the columns it wrote, and the row as it stored it when the writer has it. */
  | { kind: 'run'; key: string; columns: readonly string[]; row?: StoredRunRow }
  /** A document of a run was stored: its kind and the id of its row. */
  | { kind: 'document'; key: string; document: string; id?: number }
  /** A visit of a step was stored: the id of its step_stats row. */
  | { kind: 'visit'; key: string; step: string; id?: number }
  /** A loop row of the run was written. */
  | { kind: 'loop'; key: string }
  /** A review round of a step was opened or settled: the id of the round. */
  | { kind: 'review-round'; key: string; step: string; round?: string }
  /** A check of a step started, ended or took a new figure: the id of its round. */
  | { kind: 'check'; key: string; step: string; round?: string }
  /** An agent of a step started, ended or took a new figure. */
  | { kind: 'agent'; key: string; step: string }
  /** The run and its rows are gone; `scope` is the milestone and the backlog its top-level run counted in, read before the rows went. */
  | { kind: 'removed'; key: string; scope?: { milestoneId: number | null; backlogId: number | null }[] }
  /** The label of the run's backlog task changed. */
  | { kind: 'label'; key: string };

/** A step event was appended: its sequence number. It reaches a watch only through a refresh, never the hub. */
export interface StepEventChange {
  kind: 'event';
  key: string;
  step: string;
  seq: number;
}

/**
 * The ids of the items a watch's own owner rebuilt or wrote (a readiness item id, a remote host name).
 * It reaches a watch only through a refresh, never the hub.
 */
export interface ItemsChange {
  kind: 'items';
  ids: readonly string[];
}

/**
 * A backlog was written: its name. A watch is handed one for each backlog change of a batch that it heeds; it never goes
 * through the hub.
 */
export interface BacklogWatchChange {
  kind: 'backlog';
  backlog: string;
}

/** What a watched read can be told it changed. */
export type WatchChange = LiveChange | StepEventChange | ItemsChange | BacklogWatchChange;

/** The ids that the items changes of a batch name. */
export function namedItems(changes: readonly WatchChange[]): Set<string> {
  return new Set(
    changes.filter((change): change is ItemsChange => change.kind === 'items').flatMap((change) => change.ids),
  );
}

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
  /** The id of the first decision added; null when none was. Its decisions are the ones from this id on. */
  firstDecisionId: number | null;
  /** The ids of the decisions a write ended, in the order they were ended. */
  endedDecisionIds: number[];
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
    firstDecisionId: null,
    endedDecisionIds: [],
    requirements: false,
    events: 0,
  };
}

/** True for the change of an in-flight spend: it writes the run's cost alone, and no stored figure moves with it. */
export function isSpendOnly(change: LiveChange): boolean {
  return change.kind === 'run' && change.columns.length > 0 && change.columns.every((column) => column === 'spentUsd');
}
