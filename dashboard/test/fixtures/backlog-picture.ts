import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogFigures } from '@contract/backlog/figures';
import type { OverviewMilestone } from '@contract/api';
import { boardBacklog } from './backlog-fixtures';
import { PICTURE_GOAL, pictureScopes } from './overview-picture';

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** The milestone cost of the picture: what the progress card shows as money so far. */
export const PICTURE_COST = { usd: 143.96, tasksUsd: 130.4, plannerUsd: 13.56 };

const REPOSITORIES = ['inshop-api', 'inshop-admin', 'inshop-legacy', 'inshop-docs'];

type Task = BacklogView['tasks'][number];

/** A task cut from a board task: a new slug, its own place and status. */
function cutFrom(template: Task, slug: string, position: number, overrides: Partial<Task> = {}): Task {
  return { ...template, key: `run-${slug}`, slug, title: `Task ${slug}`, position, ...overrides };
}

/**
 * The backlog page of the approved picture: milestone 1 has 4 running, 9 waiting and 10 merged tasks over four
 * repositories, milestone 2 is queued. It is the board's backlog with those counts, so every board task is still there.
 */
export function pictureBacklog(name: string): BacklogView {
  const board = boardBacklog();
  const bySlug = (slug: string): Task => board.tasks.find((task) => task.slug === slug) as Task;
  const [running, waiting, merged] = [bySlug('f95'), bySlug('f124'), bySlug('f141')];
  const extra = [
    cutFrom(running, 'f125', 5, { runKey: 'run-f125' }),
    ...Array.from({ length: 7 }, (_, index) => cutFrom(waiting, `f15${index}`, 20 + index)),
    ...Array.from({ length: 3 }, (_, index) =>
      cutFrom(merged, `f16${index}`, 30 + index, {
        runKey: `run-f16${index}`,
        mergedAt: `2025-12-0${index + 1}T10:00:00.000Z`,
      }),
    ),
  ];
  const kept = board.tasks.filter((task) => task.milestone === null || task.milestone === 1 || task.slug === 'f130');
  return {
    ...board,
    name,
    repositories: REPOSITORIES,
    mergeMode: 'green',
    milestones: [
      {
        ...board.milestones[0],
        title: 'Record what the legacy system does',
        goal: PICTURE_GOAL,
        etaMs: 10 * HOUR + 30 * MINUTE,
        cost: PICTURE_COST,
      },
      { ...board.milestones[1], number: 2, title: 'The rewrite', goal: 'Build the new system to the recording.' },
    ],
    tasks: [...kept, ...extra],
  };
}

/** The figures of a backlog that shows the picture: working, the active milestone at 45% with its cost. */
export function pictureFigures(template: BacklogFigures, name: string): BacklogFigures {
  const [scope] = pictureScopes();
  if (scope === undefined || template.active === null) return template;
  const active: OverviewMilestone = { ...template.active, backlog: name, cost: PICTURE_COST };
  return { ...template, backlog: name, scope: { ...scope, backlog: name }, proposed: [], shown: 1, active };
}
