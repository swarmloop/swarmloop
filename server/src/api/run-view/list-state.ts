import type { RunRow } from '../../history/runs/reads/listed-runs';
import { needsLook } from '../../contract/views/run-list';
import { mergeView } from './status';
import type { RunSummary } from '../../contract/api';
import {
  parseSubtasks,
  runTaskStatus,
  shownTaskState,
  SUBTASKS_KIND,
  type Subtask,
  type SubtaskStatus,
} from '../../contract/steps/subtask';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { OwnState } from './own-state';

type ListState = Pick<RunSummary, 'state' | 'stateReason' | 'outcome' | 'task' | 'taskCounts' | 'tasksNeedLook'>;

/** What `list()` has read of the runs before the states are worked out. */
interface ListFacts {
  /** The key of each run, by id. */
  keys: Map<number, string>;
  /** The subtask runs of each parent, by parent id. */
  childrenOf: Map<number, RunRow[]>;
  /** The tasks of each plan, by the key of the run that holds it. */
  plans: Map<string, Subtask[]>;
}

/** The tasks of the latest plan of every run that can hold one: each parent and each run that is not done, by run key. */
export async function listPlans(
  documents: Pick<DocumentRepository, 'latestDocuments'>,
  runs: RunRow[],
  childrenOf: Map<number, RunRow[]>,
): Promise<Map<string, Subtask[]>> {
  const holders = runs.filter((run) => run.status !== 'done' || childrenOf.has(run.id));
  const found = await documents.latestDocuments(
    holders.map((run) => run.id),
    [SUBTASKS_KIND],
  );
  const bodies = new Map(found.map((document) => [document.runId, document.body]));
  return new Map(holders.map((run) => [run.key, parseSubtasks(bodies.get(run.id) ?? null)]));
}

function taskOf(run: RunRow, own: OwnState, plan: Subtask[] | undefined): Pick<RunSummary, 'task'> {
  const index = plan?.findIndex((task) => task.id === run.taskId) ?? -1;
  const task = plan?.[index];
  if (!task) return {};
  return { task: { index, status: shownTaskState(task, { ...own, currentStep: run.currentStep }) } };
}

function countsOf(plan: Subtask[], children: RunRow[], states: Map<string, OwnState>): Pick<RunSummary, 'taskCounts'> {
  const statuses = plan.map((task) => {
    const child = [...children].reverse().find((run) => run.taskId === task.id);
    const own = child ? states.get(child.key) : undefined;
    return shownTaskState(task, child && own ? { ...own, currentStep: child.currentStep } : undefined);
  });
  return { taskCounts: countStatuses(statuses) };
}

function countStatuses(statuses: SubtaskStatus[]): Partial<Record<SubtaskStatus, number>> {
  const counts = new Map<SubtaskStatus, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return Object.fromEntries(counts);
}

/** The subtask runs' own statuses: the counts of an epic that has no plan to count from. */
function countsOfRuns(children: RunRow[], states: Map<string, OwnState>): Pick<RunSummary, 'taskCounts'> {
  const statuses = children.flatMap((child) => {
    const own = states.get(child.key);
    return own ? [runTaskStatus({ ...own, currentStep: child.currentStep })] : [];
  });
  return { taskCounts: countStatuses(statuses) };
}

/** Whether a subtask run needs a person or has failed, the rule of the epic's group opening by itself. */
function lookNeeded(children: RunRow[], states: Map<string, OwnState>): boolean {
  return children.some((child) => {
    const own = states.get(child.key);
    return own !== undefined && needsLook({ ...own, parentKey: 'epic', ...mergeView(child) });
  });
}

/** An epic's task counts (its plan's, else its subtask runs') and whether a subtask needs a look. */
function epicOf(
  plan: Subtask[] | undefined,
  children: RunRow[],
  states: Map<string, OwnState>,
): Pick<RunSummary, 'taskCounts' | 'tasksNeedLook'> {
  if (children.length === 0 && !(plan && plan.length > 0)) return {};
  const counts = plan && plan.length > 0 ? countsOf(plan, children, states) : countsOfRuns(children, states);
  return { ...counts, tasksNeedLook: lookNeeded(children, states) };
}

/** The derived state of every run, its place in its parent's plan, and the task counts of every run with a plan, by run key. */
export function listStates(
  runs: RunRow[],
  { keys, childrenOf, plans }: ListFacts,
  states: Map<string, OwnState>,
): Record<string, ListState> {
  const result: Record<string, ListState> = {};
  for (const run of runs) {
    const own = states.get(run.key) as OwnState;
    const parentKey = typeof run.parentRunId === 'number' ? keys.get(run.parentRunId) : undefined;
    const ownPlan = plans.get(run.key);
    result[run.key] = {
      ...own,
      ...taskOf(run, own, plans.get(parentKey ?? '')),
      ...epicOf(ownPlan, childrenOf.get(run.id) ?? [], states),
    };
  }
  return result;
}
