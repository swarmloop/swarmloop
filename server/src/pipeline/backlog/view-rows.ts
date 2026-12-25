import type {
  BacklogEventView,
  BacklogMilestoneView,
  BacklogTaskName,
  BacklogTaskView,
  BacklogView,
} from '../../contract/backlog/backlog';
import type { SubtaskStatus } from '../../contract/steps/subtask';
import { fileRoute } from '../../contract/documents/run-files';
import type {
  BacklogEventRecord,
  BacklogRecord,
  BacklogTaskRecord,
  MilestoneRecord,
  RequirementRecord,
} from '../../history/backlog/writers';
import type { RunEntity } from '../../history/entities';
import { storedState } from '../../history/run-state';
import { milestoneCost, type MilestoneCost } from './milestone-cost';
import { shownFacts } from './planner/facts/record-facts';
import { noFigures, type TaskFigures } from './task-figures';
import { waitsForOf } from './waits-for';

type TaskFigure = ReturnType<typeof noFigures>;
type BacklogFigures = Awaited<ReturnType<TaskFigures['of']>>;

/** What the rows of one backlog's page are made from: the milestones' numbers, the started runs and their figures. */
interface RowSources {
  backlog: Pick<BacklogRecord, 'mergeMode'>;
  /** The status of the task with this slug; undefined for a slug no task read holds. */
  statusOf: (slug: string) => SubtaskStatus | undefined;
  /** The number of the milestone with this id; null for none. */
  numberOf: (milestoneId: number | null) => number | null;
  runs: ReadonlyMap<string, RunEntity>;
  figureOf: (runKey: string | null) => TaskFigure;
}

/** The state of a task's run from the run's row; null when the task has no run or the server does not know its key. */
function runStateOf(runKey: string | null, runs: ReadonlyMap<string, RunEntity>): BacklogTaskView['run'] {
  const row = runKey === null ? undefined : runs.get(runKey);
  if (row === undefined) return null;
  const { state, reason, outcome } = storedState(row);
  return { state, stateReason: reason, outcome };
}

/** The row of a task on the page: its own fields, its run's state and its kept figures. */
export function taskViewOf(task: BacklogTaskRecord, sources: RowSources): BacklogTaskView {
  const { backlog, numberOf, runs, figureOf, statusOf } = sources;
  return {
    key: task.key,
    slug: task.slug,
    title: task.title,
    covers: task.covers,
    depends: task.depends,
    milestone: numberOf(task.milestoneId),
    status: task.status,
    waitsFor: waitsForOf(task.depends, statusOf),
    note: task.note,
    runKey: task.runKey,
    run: runStateOf(task.runKey, runs),
    waitsForOk:
      task.runKey !== null && task.status === 'green' && !task.mergeOk && (backlog.mergeMode === 'ok' || task.manual),
    repositories: task.repositories,
    merged: task.merged,
    revision: task.revision ?? 0,
    attachments: task.attachments.map((ref) => ({
      ...ref,
      path: fileRoute(task.attachmentsOwner ?? task.key, 'attachments', ref.name),
    })),
    position: task.position,
    ...figureOf(task.runKey),
  };
}

/** The number of the milestone with an id, among the milestones of one backlog; null for none. */
export function milestoneNumbers(milestones: readonly MilestoneRecord[]): RowSources['numberOf'] {
  const numbers = new Map(milestones.map((milestone) => [milestone.id as number, milestone.number]));
  return (milestoneId) => (milestoneId === null ? null : (numbers.get(milestoneId) ?? null));
}

/**
 * The sources of the rows of one backlog's page, from its milestones, the runs of the tasks read and their figures.
 * `statuses` are the statuses of the tasks the rows' dependencies name, by slug.
 */
export function rowSources(
  backlog: Pick<BacklogRecord, 'mergeMode'>,
  milestones: readonly MilestoneRecord[],
  runs: ReadonlyMap<string, RunEntity>,
  figures: BacklogFigures,
  statuses: ReadonlyMap<string, SubtaskStatus>,
): RowSources {
  return {
    backlog,
    statusOf: (slug) => statuses.get(slug),
    numberOf: milestoneNumbers(milestones),
    runs,
    figureOf: (runKey) => (runKey === null ? undefined : figures.byRun.get(runKey)) ?? noFigures(),
  };
}

/** What a milestone's time left and cost are read from: all its tasks and their figures, and the kept costs by milestone id. */
interface MilestoneSources {
  tasks: readonly BacklogTaskRecord[];
  figures: BacklogFigures;
  costs: ReadonlyMap<number, MilestoneCost>;
}

/** The row of a milestone: its place in the queue, its time left over its tasks and its kept cost. */
export function milestoneViewOf(
  milestone: MilestoneRecord,
  sources: Pick<RowSources, 'numberOf'>,
  { tasks, figures, costs }: MilestoneSources,
): BacklogMilestoneView {
  const id = milestone.id as number;
  return {
    number: milestone.number,
    title: milestone.title,
    goal: milestone.goal,
    status: milestone.status,
    queuedAfter: sources.numberOf(milestone.queuedAfterId ?? null),
    etaMs: figures.milestoneEta(tasks.filter((task) => task.milestoneId === id))?.leftMs ?? null,
    cost: costs.get(id) ?? milestoneCost(undefined),
  };
}

/** The merged tasks that cover a closed requirement, in task order; a hand close has none. */
function closedBy(
  requirement: { ref: string; status: string },
  tasks: readonly BacklogTaskRecord[],
): BacklogView['requirements'][number]['closedBy'] {
  if (requirement.status !== 'closed') return [];
  return tasks
    .filter((task) => task.status === 'merged' && task.covers.includes(requirement.ref))
    .map((task) => ({ slug: task.slug, title: task.title, key: task.key }));
}

/** The requirements of a backlog as the page lists them, each with the merged tasks that closed it. */
export function requirementViewsOf(
  requirements: readonly RequirementRecord[],
  tasks: readonly BacklogTaskRecord[],
  numberOf: RowSources['numberOf'],
): BacklogView['requirements'] {
  return requirements.map((requirement) => ({
    ref: requirement.ref,
    milestone: numberOf(requirement.milestoneId) as number,
    text: requirement.text,
    status: requirement.status,
    closedBy: closedBy(requirement, tasks),
  }));
}

/** The events of a backlog as the page lists them. */
export function eventViewsOf(events: readonly BacklogEventRecord[]): BacklogEventView[] {
  return events.map(({ kind, facts, createdAt }) => ({ kind, facts: shownFacts(facts), at: createdAt }));
}

/** A task by name, status and place, for the editor and the chat. */
export function taskNameOf(task: BacklogTaskRecord, numberOf: RowSources['numberOf']): BacklogTaskName {
  return {
    slug: task.slug,
    title: task.title,
    milestone: numberOf(task.milestoneId),
    status: task.status,
    runKey: task.runKey,
  };
}
