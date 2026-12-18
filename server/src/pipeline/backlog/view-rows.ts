import type { BacklogMilestoneView, BacklogTaskView, BacklogView } from '../../contract/backlog/backlog';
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
import { milestoneCost } from './milestone-cost';
import { shownFacts } from './planner/facts/record-facts';
import { noFigures, type TaskFigures } from './task-figures';

type TaskFigure = ReturnType<typeof noFigures>;
type BacklogFigures = Awaited<ReturnType<TaskFigures['of']>>;

/** What the rows of one backlog's page are made from: the milestones' numbers, the started runs and their figures. */
interface RowSources {
  backlog: Pick<BacklogRecord, 'mergeMode'>;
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
  const { backlog, numberOf, runs, figureOf } = sources;
  return {
    key: task.key,
    slug: task.slug,
    title: task.title,
    covers: task.covers,
    depends: task.depends,
    files: task.files,
    milestone: numberOf(task.milestoneId),
    status: task.status,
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
      path: fileRoute(task.runKey ?? task.attachmentsOwner ?? task.key, 'attachments', ref.name),
    })),
    position: task.position,
    ...figureOf(task.runKey),
  };
}

/** The sources of the rows of one backlog's page, from its milestones, the runs of the tasks read and their figures. */
export function rowSources(
  backlog: Pick<BacklogRecord, 'mergeMode'>,
  milestones: readonly MilestoneRecord[],
  runs: ReadonlyMap<string, RunEntity>,
  figures: BacklogFigures,
): RowSources {
  const numbers = new Map(milestones.map((milestone) => [milestone.id as number, milestone.number]));
  return {
    backlog,
    numberOf: (milestoneId) => (milestoneId === null ? null : (numbers.get(milestoneId) ?? null)),
    runs,
    figureOf: (runKey) => (runKey === null ? undefined : figures.byRun.get(runKey)) ?? noFigures(),
  };
}

/** What a milestone's time left and cost are worked out from: all its tasks, their figures and the planner turns' cost. */
interface MilestoneSources {
  tasks: readonly BacklogTaskRecord[];
  figures: BacklogFigures;
  turnUsd: ReadonlyMap<number, number>;
}

/** The row of a milestone: its place in the queue, its time left over its tasks and its cost. */
export function milestoneViewOf(
  milestone: MilestoneRecord,
  sources: Pick<RowSources, 'numberOf' | 'figureOf'>,
  { tasks, figures, turnUsd }: MilestoneSources,
): BacklogMilestoneView {
  const id = milestone.id as number;
  const costed = tasks.map((task) => ({ milestoneId: task.milestoneId, usd: sources.figureOf(task.runKey).usd }));
  return {
    number: milestone.number,
    title: milestone.title,
    goal: milestone.goal,
    status: milestone.status,
    queuedAfter: sources.numberOf(milestone.queuedAfterId ?? null),
    etaMs: figures.milestoneEta(tasks.filter((task) => task.milestoneId === id))?.leftMs ?? null,
    cost: milestoneCost(id, costed, turnUsd),
  };
}

/** The merged tasks that cover a closed requirement, in task order; a hand close has none. */
function closedBy(requirement: { ref: string; status: string }, tasks: readonly BacklogTaskRecord[]): string[] {
  if (requirement.status !== 'closed') return [];
  return tasks
    .filter((task) => task.status === 'merged' && task.covers.includes(requirement.ref))
    .map((task) => task.slug);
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
export function eventViewsOf(events: readonly BacklogEventRecord[]): BacklogView['events'] {
  return events.map(({ kind, facts, createdAt }) => ({ kind, facts: shownFacts(facts), at: createdAt }));
}
