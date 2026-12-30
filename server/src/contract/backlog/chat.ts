import type { AttachmentRef } from '../documents/attachments';
import type { ListChanges } from '../views/list-changes';
import type { RunBrief } from '../views/run-brief';
import type {
  BacklogDecisionView,
  BacklogEventView,
  BacklogMilestoneView,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogTaskName,
  BacklogTaskView,
  BacklogView,
} from './backlog';

export type MessageAuthor = 'person' | 'planner';

/** What a message is: a plain one, a line that says why the planner answered a run, an action it dropped, or a failed turn. */
export type MessageKind = 'message' | 'info' | 'refused' | 'failed';

/** A turn is `running`, then `applied` (its actions are written) and `done`, or `failed` and waiting for Resume, or `waiting` for a usage limit. */
export type TurnStatus = 'running' | 'applied' | 'done' | 'failed' | 'waiting';

/** Where a person's message stands: no running turn has it, the running turn has it, or the turn that took it was applied. */
export type MessageState = 'waiting' | 'read' | 'answered';

/** A start only the owner takes, which the planner offers with its message: a milestone, or a task by its id. */
export type StartOffer = { milestone: number } | { task: string };

/** A message of the conversation between a person and the planner of a backlog. */
export interface BacklogMessageView {
  id: number;
  author: MessageAuthor;
  kind: MessageKind;
  text: string;
  /** The number of the milestone the planner offers to run right under this message; empty for any other message. */
  proposes: number | null;
  /** The starts the planner offers with this message; the dashboard shows each one's button while it is still possible. */
  offers: StartOffer[];
  createdAt: string;
  /** Where a person's message stands; a planner's message has none. */
  state?: MessageState;
  /** The files sent with the message. */
  attachments?: AttachmentRef[];
}

/** A turn of the planner as the conversation shows it. */
export interface BacklogTurnView {
  status: TurnStatus;
  /** Why the turn failed or waits, in plain words. */
  reason: string;
  /** When a waiting turn tries again. */
  nextTryAt: string | null;
  /** What the turn's agent used, once it launched. */
  runtime?: string;
  model?: string;
  effort?: string | null;
  tokensIn?: number;
  tokensOut?: number;
  /** Cost in dollars. */
  usd?: number;
  durationMs?: number;
  startedAt?: string;
}

/** What `GET /backlogs/:name/messages` answers; `older` is how many earlier messages the list leaves out. */
export interface BacklogChatView {
  messages: BacklogMessageView[];
  older: number;
  /** The planner's newest turn; null before it has had one. */
  lastTurn: BacklogTurnView | null;
  /** The newest events of the backlog, newest first. */
  events: BacklogEventView[];
  /** The tasks its events and messages name, and those of the milestones its messages propose or offer. */
  tasks: BacklogTaskName[];
}

/** The body of `POST /backlogs/:name/messages`. @public */
export interface PostBacklogMessageBody {
  text: string;
  /** The ids of uploaded files to keep with the message. */
  attachments?: string[];
}

/** What a write or a batch of run changes changed of one backlog's page: only the items it touched. */
export interface BacklogItemsPart {
  /** The backlog's repositories, merge mode and paused flag, when one of them changed. */
  own?: Pick<BacklogView, 'repositories' | 'readOnly' | 'mergeMode' | 'paused'>;
  /** The task rows that changed (by slug), the slugs that are gone and the slugs in the backlog's task order. */
  tasks: ListChanges<BacklogTaskView>;
  /** The milestones that changed (by number), with their money and time left, and the numbers in order. */
  milestones: ListChanges<BacklogMilestoneView>;
  /** The subtask lines that changed (by run key) of each epic task (by slug) whose subtask a change touched, and the run keys in the lines' order. */
  subtasks: Record<string, ListChanges<BacklogSubtaskView>>;
  /** The whole requirements list, when a requirement changed. */
  requirements?: BacklogView['requirements'];
  /** The decisions added, oldest first. */
  decisions: BacklogDecisionView[];
  /** The id of the newest decision the part carries; null when it carries none. */
  lastDecisionId: number | null;
  /** The ids of the decisions that ended, which the page drops from the decisions it holds. */
  endedDecisions: number[];
  /** The events added, newest first. */
  events: BacklogEventView[];
  /** The descriptions of the tasks whose description a write changed. */
  descriptions: Pick<BacklogTaskDetail, 'slug' | 'revision' | 'description'>[];
  /** The brief of each of the backlog's runs whose brief sources changed, by run key. */
  briefs: Record<string, RunBrief>;
}

/** What the live socket sends when a backlog's conversation or page changes. */
export interface LiveBacklog {
  backlog: string;
  message?: BacklogMessageView;
  turn?: BacklogTurnView;
  /** The items of the backlog's page that changed. */
  items?: BacklogItemsPart;
  /** The names of the tasks the message offers or proposes, which the chat may not hold yet. */
  names?: BacklogTaskName[];
  /** The backlog's entry of the list (by name), sent with its items, and the names in the list's order. */
  summaries?: ListChanges<BacklogSummary>;
}
