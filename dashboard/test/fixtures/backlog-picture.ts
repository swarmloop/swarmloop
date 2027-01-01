import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogFigures } from '@contract/backlog/figures';
import type { OverviewScope } from '@contract/api';
import { boardBacklog } from './backlog-fixtures';
import { REASON } from '@contract/reasons/reason-words';
import { PICTURE_COST, PICTURE_GOAL, pictureScopes } from './overview-picture';

const HOUR = 3_600_000;
const MINUTE = 60_000;

const REPOSITORIES = ['inshop-api', 'inshop-admin', 'inshop-legacy', 'inshop-docs'];

type Task = BacklogView['tasks'][number];

/** A task cut from a board task: a new slug, its own place and status. */
function cutFrom(template: Task, slug: string, position: number, overrides: Partial<Task> = {}): Task {
  return { ...template, key: `run-${slug}`, slug, title: `Task ${slug}`, position, ...overrides };
}

/**
 * The backlog page of the approved picture: milestone 1 has 5 running, 9 waiting and 10 merged tasks over four
 * repositories, milestone 2 is queued. It is the board's backlog with those counts, so every board task is still there.
 */
export function pictureBacklog(name: string): BacklogView {
  const board = boardBacklog();
  const bySlug = (slug: string): Task => board.tasks.find((task) => task.slug === slug) as Task;
  const [running, waiting, merged] = [bySlug('f95'), bySlug('f124'), bySlug('f141')];
  const extra = [
    cutFrom(running, 'f125', 5, { runKey: 'run-f125' }),
    cutFrom(running, 'settings-export', 6, {
      runKey: 'run-merge-wait',
      title: 'Export the legacy settings, translations and mail templates to fixtures',
      status: 'green',
      run: {
        state: 'waiting',
        stateReason: { code: REASON.readyToMerge, message: 'Ready to merge', on: 'merge' },
        outcome: null,
      },
      step: null,
      elapsedMs: 0,
      usd: 0,
      etaMs: null,
    }),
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
    owner: 'fixture',
    repositories: REPOSITORIES,
    readOnly: ['inshop-legacy'],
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
  if (scope === undefined) return template;
  return {
    ...template,
    backlog: name,
    scope: { ...scope, backlog: name, milestones: oneTaskQueued(scope) },
    proposed: [],
    shown: 1,
  };
}

/** The queued milestone as the picture shows it: its one task, `f130`, waiting, where the Overview's picture counts nine. */
function oneTaskQueued(scope: OverviewScope): OverviewScope['milestones'] {
  const waiting = { merged: 0, running: 0, waiting: 1, total: 1, percent: 0, epics: 0, subtasks: 1 };
  return scope.milestones.map((pick) =>
    pick.status === 'proposed' || pick.status === 'queued'
      ? { ...pick, block: { ...pick.block, tasks: { ...pick.block.tasks, ...waiting } } }
      : pick,
  );
}
