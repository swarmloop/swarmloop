import type { BacklogView } from '@contract/backlog/backlog';

export type Milestone = BacklogView['milestones'][number];
export type Task = BacklogView['tasks'][number];

/** One group of the board: a milestone with its tasks, or the backlog items that have no milestone. */
export interface BoardGroup {
  /** The drag group of its tasks: `tasks:M<n>`, or `tasks:items` for the backlog items. */
  key: string;
  milestone: Milestone | null;
  tasks: Task[];
  /** True for a group the board starts folded. */
  folded: boolean;
}

/** The drag group of the tasks of one milestone, or of the backlog items when `number` is null. */
export function taskGroupKey(number: number | null): string {
  return number === null ? 'tasks:items' : `tasks:M${number}`;
}

/** The milestone a task drag group stands for: its number, null for the backlog items. */
export function groupMilestone(key: string): number | null {
  return key === 'tasks:items' ? null : Number(key.slice('tasks:M'.length));
}

/** The milestones of one status by number, which is the order they are stored in. */
function withStatus(view: BacklogView, status: Milestone['status']): Milestone[] {
  return view.milestones.filter((item) => item.status === status).sort((a, b) => a.number - b.number);
}

/**
 * The milestones of one group in their stored order, as the server reads it: a milestone that follows none of the group
 * starts a chain, each chain runs along `queuedAfter`, and the chains and the unlinked ones follow by number.
 */
function chainOrder(group: Milestone[]): Milestone[] {
  const byNumber = [...group].sort((a, b) => a.number - b.number);
  const ordered: Milestone[] = [];
  const follow = (head: Milestone): void => {
    for (let at: Milestone | undefined = head; at !== undefined && !ordered.includes(at);) {
      ordered.push(at);
      const behind: number = at.number;
      at = byNumber.find((other) => other.queuedAfter === behind && !ordered.includes(other));
    }
  };
  byNumber.filter((item) => !byNumber.some((other) => other.number === item.queuedAfter)).forEach(follow);
  byNumber.forEach(follow);
  return ordered;
}

/**
 * The queued milestones in queue order: the chain that starts at the active milestone and follows `queuedAfter`;
 * a queued one the chain does not reach follows by number.
 */
function queuedInOrder(view: BacklogView): Milestone[] {
  const queued = withStatus(view, 'queued');
  const ordered: Milestone[] = [];
  let behind = view.milestones.find((item) => item.status === 'active')?.number;
  for (;;) {
    const next = queued.find((item) => item.queuedAfter === behind && !ordered.includes(item));
    if (behind === undefined || !next) {
      break;
    }
    ordered.push(next);
    behind = next.number;
  }
  return [...ordered, ...queued.filter((item) => !ordered.includes(item))];
}

/** The groups of the board: active, queued (chain order), proposed (stored order, along `queuedAfter`), accepted (folded), then the backlog items. */
export function boardGroups(view: BacklogView): BoardGroup[] {
  const tasksOf = (number: number | null): Task[] =>
    view.tasks.filter((task) => task.milestone === number).sort((a, b) => a.position - b.position);
  const of = (milestones: Milestone[], folded: boolean): BoardGroup[] =>
    milestones.map((item) => ({
      key: taskGroupKey(item.number),
      milestone: item,
      tasks: tasksOf(item.number),
      folded,
    }));
  return [
    ...of(withStatus(view, 'active'), false),
    ...of(queuedInOrder(view), false),
    ...of(chainOrder(withStatus(view, 'proposed')), false),
    ...of(withStatus(view, 'accepted'), true),
    { key: taskGroupKey(null), milestone: null, tasks: tasksOf(null), folded: false },
  ];
}

/** How many of one milestone's requirements are closed, and how many it has. */
export function requirementsMet(view: BacklogView, number: number): { closed: number; total: number } {
  const own = view.requirements.filter((item) => item.milestone === number);
  return { closed: own.filter((item) => item.status === 'closed').length, total: own.length };
}
