import { api } from '../api';
import type {
  AddRepositoryBody,
  AddTaskBody,
  ChangeTaskBody,
  CreateBacklogBody,
  MoveMilestoneBody,
  RepositoryAccessBody,
} from '@contract/commands/backlog-actions';
import type {
  BacklogDecisionView,
  BacklogShown,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogTaskName,
  BacklogView,
} from '@contract/backlog/backlog';
import type { BacklogChatView, BacklogItemsPart } from '@contract/backlog/chat';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import type { RepositoryMainView } from '@contract/views/repository-main';

const backlog = (name: string): string => `/backlogs/${encodeURIComponent(name)}`;
const task = (name: string, slug: string): string => `${backlog(name)}/tasks/${encodeURIComponent(slug)}`;
const post = (body?: unknown, headers?: Record<string, string>): RequestInit => ({
  method: 'POST',
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  ...(headers === undefined ? {} : { headers }),
});

export const listBacklogs = (): Promise<BacklogSummary[]> => api<BacklogSummary[]>('/backlogs');
export const getBacklogFigures = (tz: number): Promise<BacklogFiguresView> =>
  api<BacklogFiguresView>(`/backlog-figures?tz=${tz}`);
/** The backlog with the tasks of the milestone word `shown`: a number, `items` or `all`; null reads no task rows. */
export const getBacklog = (name: string, shown: BacklogShown | null): Promise<BacklogView> =>
  api<BacklogView>(shown === null ? backlog(name) : `${backlog(name)}?milestone=${encodeURIComponent(String(shown))}`);
export const getBacklogTaskNames = (name: string): Promise<BacklogTaskName[]> =>
  api<BacklogTaskName[]>(`${backlog(name)}/task-names`);
export const getBacklogTask = (name: string, slug: string): Promise<BacklogTaskDetail> =>
  api<BacklogTaskDetail>(task(name, slug));
export const getBacklogDecisions = (name: string): Promise<BacklogDecisionView[]> =>
  api<BacklogDecisionView[]>(`${backlog(name)}/decisions`);
export const getBacklogSubtasks = (name: string, slug: string): Promise<BacklogSubtaskView[]> =>
  api<BacklogSubtaskView[]>(`${task(name, slug)}/subtasks`);
export const createBacklog = (body: CreateBacklogBody): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>('/backlogs', post(body));
export const deleteBacklog = (name: string): Promise<void> => api<void>(backlog(name), { method: 'DELETE' });
export const getBacklogChat = (name: string): Promise<BacklogChatView> =>
  api<BacklogChatView>(`${backlog(name)}/messages`);
/** Posts a message with the ids of its uploaded files; the key makes a repeated send count once. */
export const sendBacklogMessage = (
  name: string,
  text: string,
  attachmentIds: string[],
  idempotencyKey: string,
): Promise<BacklogChatView> =>
  api<BacklogChatView>(
    `${backlog(name)}/messages`,
    post(
      { text, ...(attachmentIds.length > 0 ? { attachments: attachmentIds } : {}) },
      { 'Idempotency-Key': idempotencyKey },
    ),
  );
export const resumeBacklogTurn = (name: string): Promise<BacklogChatView> =>
  api<BacklogChatView>(`${backlog(name)}/turns/resume`, post());
export const runMilestone = (name: string, number: number): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/milestones/${number}/run`, post());
export const acceptMilestone = (name: string, number: number): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/milestones/${number}/accept`, post());
export const deleteBacklogMilestone = (name: string, number: number): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/milestones/${number}`, { method: 'DELETE' });
export const moveBacklogMilestone = (name: string, number: number, after: number | null): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/milestones/${number}`, {
    method: 'PATCH',
    body: JSON.stringify({ after } satisfies MoveMilestoneBody),
  });
export const runBacklog = (name: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/run`, post());
export const pauseBacklog = (name: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/pause`, post());
export const unpauseBacklog = (name: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/pause`, { method: 'DELETE' });
export const addBacklogRepository = (name: string, body: AddRepositoryBody): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/repositories`, post(body));
export const setRepositoryAccess = (name: string, body: RepositoryAccessBody): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/repository-access`, { method: 'PUT', body: JSON.stringify(body) });
export const addBacklogTasks = (name: string, body: AddTaskBody[]): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${backlog(name)}/tasks`, post(body));
export const changeBacklogTask = (name: string, slug: string, body: ChangeTaskBody): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(task(name, slug), { method: 'PATCH', body: JSON.stringify(body) });
export const deleteBacklogTask = (name: string, slug: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(task(name, slug), { method: 'DELETE' });
export const skipBacklogTask = (name: string, slug: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${task(name, slug)}/skip`, post());
export const mergeBacklogTask = (name: string, slug: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${task(name, slug)}/merge`, post());
export const runBacklogTaskNow = (name: string, slug: string): Promise<BacklogItemsPart> =>
  api<BacklogItemsPart>(`${task(name, slug)}/run`, post());
/** How the default branch of a repository stands now. */
export const getRepositoryMain = (name: string): Promise<RepositoryMainView> =>
  api<RepositoryMainView>(`/repositories/${encodeURIComponent(name)}/main`);
