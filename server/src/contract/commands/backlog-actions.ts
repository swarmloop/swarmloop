import type { MergeMode } from '../backlog/backlog';

/** The bodies of the backlog actions, shared by the routes and the services that run them. */
export interface CreateBacklogBody {
  name: string;
  repositories: string[];
  /** The repositories of `repositories` that are read only; a name not in it is written. */
  readOnly?: string[];
  mergeMode: MergeMode;
}

export interface ProposeMilestoneBody {
  title: string;
  goal: string;
}

export interface AddRequirementsBody {
  texts: string[];
}

export interface AddRepositoryBody {
  repository: string;
  /** Whether the repository is read only; absent means written. */
  readOnly?: boolean;
}

/** The access of a repository of the backlog: read only, or written. */
export interface RepositoryAccessBody {
  repository: string;
  readOnly: boolean;
}

export interface RecordDecisionBody {
  text: string;
  /** The milestone whose acceptance ends the line; it holds until it is replaced when left out. */
  milestone?: number;
  /** The decisions, by id, that the new one takes the place of: they end at once. */
  replaces?: number[];
}

export interface EndDecisionBody {
  decision: number;
  /** Ends the open old lines up to `decision` instead of that line alone; allowed on an old line only. */
  andOlder?: boolean;
  reason: string;
}

/** The fields of a task that a person or the planner writes. */
interface TaskFieldsBody {
  title: string;
  description: string;
  repositories: string[];
  covers: string[];
  depends: string[];
  files: string[];
  proof: string[];
  manual: boolean;
  fixesMain: string | null;
  /** The repository whose checks and CI the task tunes. */
  tunesChecks: string | null;
  /** The milestone number, or none for a backlog item. */
  milestone: number | null;
  /** Upload ids from `POST /uploads`. */
  attachments: string[];
}

export interface AddTaskBody extends Partial<TaskFieldsBody> {
  id: string;
  title: string;
  description: string;
}

/**
 * A change of a task: only the fields that are given. `expectedRevision` is the revision of the task as the caller read
 * it; a task that changed since is refused with the task as it is now. A task that has started takes only a change that
 * adds to its `depends` (the whole list, with every current dependency), and no other field.
 */
export type ChangeTaskBody = Partial<Omit<TaskFieldsBody, 'manual' | 'fixesMain' | 'tunesChecks'>> & {
  expectedRevision?: number;
  /** The 0-based place the task takes among the tasks of its target group, which is its `milestone` when given. */
  position?: number;
};

/** A backlog item: only a title and a description until it is planned. */
export interface AddItemBody {
  id: string;
  title: string;
  description: string;
}

export interface MoveItemBody {
  /** The number of the milestone the item goes to. */
  milestone: number;
}

/** Where a queued or a proposed milestone goes. */
export interface MoveMilestoneBody {
  /** The number of the milestone it follows among those of its own status, or null to go first. */
  after: number | null;
}

/** Closing a requirement says what shows it is met. */
export interface CloseRequirementBody {
  evidence: string;
}
