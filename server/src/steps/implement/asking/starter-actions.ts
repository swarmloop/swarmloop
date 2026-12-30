import type { Requirement } from '../../../contract/documents/requirement-list';
import { hasStarted, type Subtask } from '../../../contract/steps/subtask';
import type { StarterAnswerResult, TaskChange } from '../../../agent-result/definitions/starter/answer';
import { planItemsFromTasks, withAddedTasks } from '../../plan/tasks';
import type { KeepLine } from '../../shared/prompts/keep-lines';
import { mechanismErrors, type MechanismName } from '../../shared/planning/answer-checks/mechanism-errors';
import { withAdditions } from '../../shared/requirement-reads/requirement-additions';
import { withDecision } from '../../shared/visits/handoff';
import type { Need } from '../../shared/subtasks/needs';
import { coverageProblems } from '../../shared/requirement-reads/requirement-coverage';
import { refusal } from './need-refusal';
import { listsFile, type DocsLists } from '../../shared/subtasks/file-overlap';

/** What the actions of an answer act on: the contract and the task list of the parent, and the task that asked. */
export interface StarterState {
  contract: string;
  tasks: Subtask[];
  requirements: Requirement[];
  /** The kept capabilities of the plan, carried as they are and grown by the lines of added tasks. */
  keep: KeepLine[];
  /** The run's mechanisms: an added task names only these. */
  mechanisms: MechanismName[];
  asker: string;
  /** The docs list of each of the parent's repositories, by name: a file under its repository's own list orders no tasks. */
  docs: DocsLists;
  /** The task ids of the epic's parts that have ended: an added task may not take one of them. */
  spent: readonly string[];
}

/** The part of the state that the task list, the requirements, the kept capabilities and the mechanisms give. */
export type StarterPlan = Pick<StarterState, 'tasks' | 'requirements' | 'keep' | 'mechanisms' | 'spent'>;

/** One change of the task list with its reason, as the plan items of the task before and after it. */
export interface PlanChange {
  taskId: string;
  reason: string;
  before: string[];
  after: string[];
}

/** What an answer did: the refusals, or the new contract, tasks, requirements and kept capabilities, the tasks the asker waits for, and the plan changes. */
export interface AppliedAnswer {
  errors: string[];
  contract: string;
  tasks: Subtask[];
  requirements: Requirement[];
  keep: KeepLine[];
  waitFor: Need[];
  changes: PlanChange[];
  /** The ended task ids after the answer: the ones it had, and those its drops take out of the list. */
  spent: readonly string[];
}

const lineOf = (task: Subtask): string => planItemsFromTasks([task])[0];

/** What is wrong with the actions of an answer where the answer may not act. The schema has already checked the decision. */
export function decisionErrors(answer: StarterAnswerResult, mayAct: boolean): string[] {
  const acts = [answer.waitFor, answer.addTask, answer.changeTask, answer.dropTask, answer.requirements].some(
    (given) => given?.length,
  );
  return acts && !mayAct ? ['actions are not allowed here: send the decision only'] : [];
}

/** The contract with the answer's decision line, when the answer gives one: a blank decision writes no line. */
function withAnswerDecision(contract: string, asker: string, decision: string, at: string): string {
  return decision.trim() ? withDecision(contract, asker, decision, at) : contract;
}

/**
 * True when a change gives the task a file and takes nothing from it: only its files, with every current file still
 * covered by the change, and a file it gives that the current list does not cover (see `listsFile`, with the parent's
 * repositories).
 */
function addsFilesOnly(task: Subtask, change: TaskChange, repos: string[]): boolean {
  const kept = (change.files ?? []).map((file) => file.trim());
  const current = task.files.map((file) => file.trim());
  return (
    Object.keys(change).every((field) => ['id', 'reason', 'files'].includes(field)) &&
    current.every((file) => listsFile(kept, file, repos)) &&
    kept.some((file) => !listsFile(current, file, repos))
  );
}

/**
 * The refusals of the changes and drops: a task that does not exist, a task that has started (it may only gain
 * files, with changeTask) and a change with no reason.
 */
function changeErrors(tasks: Subtask[], answer: StarterAnswerResult, repos: string[]): string[] {
  const changes = [
    ...(answer.changeTask ?? []).map((change) => ({ ...change, gain: change, verb: 'changeTask' })),
    ...(answer.dropTask ?? []).map(({ id, reason }) => ({ gain: null, verb: 'dropTask', id, reason })),
  ];
  return changes.flatMap(({ gain, verb, id, reason }) => {
    const task = tasks.find((item) => item.id === id);
    if (!task) return [`${verb}: no task has the id ${id}`];
    if (hasStarted(task) && !(gain && addsFilesOnly(task, gain, repos))) {
      return [
        `${id} has started: changeTask may only add files to it, and dropTask is only for tasks that have not started`,
      ];
    }
    return reason.trim() ? [] : [`${verb} ${id}: say why`];
  });
}

/** An added task may not take the id of a part that has ended: that part's run stays as it ended and cannot start again. */
function spentErrors(answer: StarterAnswerResult, spent: readonly string[]): string[] {
  return (answer.addTask ?? [])
    .filter((task) => spent.includes(task.id))
    .map((task) => `${task.id} belongs to a part that has ended: give the new task another id`);
}

/** The ids the answer's drops take out of the list: a task no longer listed has ended, so its id is spent. */
function droppedIds(answer: StarterAnswerResult): string[] {
  return (answer.dropTask ?? []).map((drop) => drop.id);
}

/** The task list after the changes and drops of the answer, and one plan change for each. */
function changedTasks(tasks: Subtask[], answer: StarterAnswerResult): { tasks: Subtask[]; changes: PlanChange[] } {
  const changes: PlanChange[] = [];
  const changed = tasks.map((task) => {
    const change = answer.changeTask?.find((item) => item.id === task.id);
    if (!change) return task;
    const { id, reason, ...fields } = change;
    const next = { ...task, ...fields };
    changes.push({ taskId: id, reason, before: [lineOf(task)], after: [lineOf(next)] });
    return next;
  });
  const dropped = answer.dropTask ?? [];
  for (const { id, reason } of dropped) {
    changes.push({ taskId: id, reason, before: [lineOf(tasks.find((task) => task.id === id) as Subtask)], after: [] });
  }
  return { tasks: changed.filter((task) => !dropped.some((drop) => drop.id === task.id)), changes };
}

/**
 * What an answer of the planner does to the parent: its decision goes into the contract with its time, tasks are
 * added at the end, tasks that have not started are changed or dropped (a started task may only gain files), and `waitFor` names the tasks the asker waits
 * for. `source` says who asked for the tasks that are added. Every change is checked as the planner's own plan is. With any refusal nothing but the decision is applied.
 */
export function applyStarterAnswer(
  state: StarterState,
  answer: StarterAnswerResult,
  at: string,
  source = `Subtask ${state.asker} asked for it`,
): AppliedAnswer {
  const decided = withAnswerDecision(state.contract, state.asker, answer.decision, at);
  const refused = (errors: string[]): AppliedAnswer => ({
    errors,
    contract: decided,
    tasks: state.tasks,
    requirements: state.requirements,
    keep: state.keep,
    waitFor: [],
    changes: [],
    spent: state.spent,
  });
  // The parent's repositories are the names its docs lists are keyed by.
  const repos = [...state.docs.keys()];
  const spent = [...state.spent, ...droppedIds(answer)];
  const early = [
    ...decisionErrors(answer, true),
    ...changeErrors(state.tasks, answer, repos),
    ...spentErrors(answer, spent),
  ];
  if (early.length > 0) return refused(early);
  const changed = changedTasks(state.tasks, answer);
  const limits = { maySplit: true, maxTasks: Number.POSITIVE_INFINITY };
  // The stored keep lines are carried as they are: the pass brings them in line with the tasks that went.
  const stored = { contract: state.contract, tasks: changed.tasks, keep: [] };
  const added = answer.addTask ?? [];
  const given = { contract: answer.contract ?? [], tasks: added, keep: answer.keep ?? [] };
  const { graph, errors } = withAddedTasks(stored, given, limits, state.docs);
  if (!graph) return refused(errors);
  const mechanisms = mechanismErrors({ plan: [], mechanism: [], tasks: added }, state.mechanisms);
  if (mechanisms.length > 0) return refused(mechanisms);
  const requirements = withAdditions(state.requirements, answer.requirements ?? []);
  const touched = added.length + changed.changes.length + (requirements.length - state.requirements.length) > 0;
  const units = graph.tasks.map((task) => ({ item: lineOf(task), covers: task.covers ?? [] }));
  const uncovered = touched && requirements.length > 0 ? coverageProblems(requirements, units) : [];
  const waits = (answer.waitFor ?? []).flatMap((need) => {
    const asker = graph.tasks.find((task) => task.id === state.asker);
    const reason = asker ? refusal(asker, need, graph.tasks) : `no task has the id ${state.asker}`;
    return reason ? [`waitFor: ${need.id}: ${reason}`] : [];
  });
  if (uncovered.length + waits.length > 0) return refused([...uncovered, ...waits]);
  const why = answer.decision.trim() || answer.reason?.trim() || '';
  const reason = why ? `${source}: ${why}` : source;
  const appended = graph.tasks.slice(stored.tasks.length);
  return {
    errors: [],
    contract: withAnswerDecision(graph.contract, state.asker, answer.decision, at),
    tasks: graph.tasks,
    requirements,
    keep: [...state.keep, ...graph.keep],
    waitFor: answer.waitFor ?? [],
    changes: [
      ...changed.changes,
      ...appended.map((task) => ({ taskId: task.id, reason, before: [], after: [lineOf(task)] })),
    ],
    spent,
  };
}
