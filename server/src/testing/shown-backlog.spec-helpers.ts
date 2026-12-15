import type { BacklogSubtaskView, BacklogSummary, BacklogView } from '../contract/backlog/backlog';
import type { BacklogChatView } from '../contract/backlog/chat';
import type { RouteReads } from './route-reads.spec-helpers';

/**
 * What the backlog page shows after a reload: the backlog page and its chat as their routes answer, and what opens on
 * it: each task's description, the decisions, and an epic's subtask lines.
 */
export interface ShownBacklog {
  view: BacklogView;
  chat: BacklogChatView;
  descriptions: Record<string, string>;
  decisions: BacklogView['decisions'];
  subtaskLines: Record<string, BacklogSubtaskView[]>;
}

export async function shownBacklog(reads: RouteReads, name: string): Promise<ShownBacklog> {
  const [view, chat] = await Promise.all([
    reads.json<BacklogView>(`/backlogs/${name}`),
    reads.json<BacklogChatView>(`/backlogs/${name}/messages`),
  ]);
  return {
    view,
    chat,
    descriptions: Object.fromEntries(view.tasks.map((task) => [task.slug, task.description])),
    decisions: view.decisions,
    subtaskLines: Object.fromEntries(
      view.tasks.filter((task) => task.subtasks.length > 0).map((task) => [task.slug, task.subtasks]),
    ),
  };
}

/** What the backlogs list shows after a reload. */
export function shownBacklogs(reads: RouteReads): Promise<BacklogSummary[]> {
  return reads.json<BacklogSummary[]>('/backlogs');
}
