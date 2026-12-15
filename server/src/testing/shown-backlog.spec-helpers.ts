import type {
  BacklogDecisionView,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogView,
} from '../contract/backlog/backlog';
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
  decisions: BacklogDecisionView[];
  subtaskLines: Record<string, BacklogSubtaskView[]>;
}

export async function shownBacklog(reads: RouteReads, name: string, held?: ShownBacklog | null): Promise<ShownBacklog> {
  const [view, chat] = await Promise.all([
    reads.json<BacklogView>(`/backlogs/${name}`),
    reads.json<BacklogChatView>(`/backlogs/${name}/messages`),
  ]);
  return opened(reads, name, view, chat, held);
}

/**
 * The backlog page of a view and a chat, with what opens on it read through its routes. A page that already holds an
 * earlier one keeps what it read while its key is the same: a description by the task's revision, the decisions by
 * their count; an epic's subtask lines are read again each time.
 */
export async function opened(
  reads: RouteReads,
  name: string,
  view: BacklogView,
  chat: BacklogChatView,
  held?: ShownBacklog | null,
): Promise<ShownBacklog> {
  const earlier = new Map(held?.view.tasks.map((task) => [task.slug, task.revision]));
  const kept = (slug: string, revision: number) =>
    held !== null && held !== undefined && earlier.get(slug) === revision;
  const epics = view.tasks.filter((task) => Object.values(task.subtaskCounts).some((count) => (count ?? 0) > 0));
  const [descriptions, decisions, lines] = await Promise.all([
    Promise.all(
      view.tasks.map(async (task) =>
        kept(task.slug, task.revision)
          ? ([task.slug, held!.descriptions[task.slug]] as const)
          : ([
              task.slug,
              (await reads.json<BacklogTaskDetail>(`/backlogs/${name}/tasks/${task.slug}`)).description,
            ] as const),
      ),
    ),
    held && held.view.decisionCount === view.decisionCount
      ? held.decisions
      : reads.json<BacklogDecisionView[]>(`/backlogs/${name}/decisions`),
    Promise.all(epics.map((task) => reads.json<BacklogSubtaskView[]>(`/backlogs/${name}/tasks/${task.slug}/subtasks`))),
  ]);
  return {
    view,
    chat,
    descriptions: Object.fromEntries(descriptions),
    decisions,
    subtaskLines: Object.fromEntries(
      epics.map((task, index) => [task.slug, lines[index]] as const).filter(([, found]) => found.length > 0),
    ),
  };
}

/** What the backlogs list shows after a reload. */
export function shownBacklogs(reads: RouteReads): Promise<BacklogSummary[]> {
  return reads.json<BacklogSummary[]>('/backlogs');
}
