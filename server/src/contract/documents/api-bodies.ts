import type { CommandInput } from '../commands/command';

export interface TicketKeysBody {
  prompt: string;
  key?: string;
}

export interface TicketKeysView {
  keys: string[];
}

export interface CreateRunBody extends CommandInput {
  key?: string;
  prompt?: string;
  path?: string;
  projects?: string[];
  phases?: string[];
  /** Ids of uploaded files (`POST /uploads`) the run's agents read. */
  attachments?: string[];
}

export interface ReplayBody extends CommandInput {
  prompt?: string;
  phases?: string[];
  /** Ids of uploaded files (`POST /uploads`) the run's agents read. */
  attachments?: string[];
}

export interface ResumeBody extends CommandInput {
  prompt?: string;
}

/** Who decided an answer: the planner itself, or the person whose words the planner relays. */
export type AnswerSource = 'planner' | 'person';

export interface AnswersBody extends CommandInput {
  answers?: { kind?: string; id?: string; body?: string }[];
}

export interface AddProjectBody extends CommandInput {
  name?: string;
}

export interface SkipTaskBody extends CommandInput {
  taskId?: string;
}

export interface RemovedRunView {
  key: string;
}
