import { ERROR_CODES } from '../reasons/error-codes';
import {
  ASKS_PLANNER_WORDS,
  NEEDS_ANSWERS,
  REASON,
  type RunOutcome,
  type RunState,
  type StateReason,
  type SubtaskStatus,
} from '../states/run-state';
import { blockedOnPerson, waitsOnMerge } from '../states/waits';

/** One task in the `subtasks` document of a parent run. */
export interface Subtask {
  id: string;
  title: string;
  description: string;
  /** Ids of the tasks that must be done before this one starts. */
  depends: string[];
  files: string[];
  proof: string;
  /** The ids of the requirements the task serves. */
  covers?: string[];
  status: SubtaskStatus;
  /** What the pass says about the task, such as the tasks it waits for. */
  note?: string;
  /** The merge commit per repository, for the merge requests of this task that the server has merged. Kept while the task is partly merged. */
  merged?: Record<string, string>;
}

export type { SubtaskStatus };

/** The kinds a subtask reads from its parent: the task list, and the decisions that bind every subtask. */
export const SUBTASKS_KIND = 'subtasks';
export const CONTRACT_KIND = 'contract';

export function parseSubtasks(body: string | null): Subtask[] {
  if (!body?.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(body);
    return Array.isArray(parsed) ? withStatuses((parsed as Partial<Subtask>[]).map(withDepends)) : [];
  } catch {
    return [];
  }
}

function withDepends(task: Partial<Subtask>): Subtask {
  return { ...task, depends: task.depends ?? [] } as Subtask;
}

/** The tasks as every reader sees them: a task without a status, or with the plan's `pending`, is `waiting`. */
export function withStatuses(tasks: Subtask[]): Subtask[] {
  return tasks.map((task) => ({
    ...task,
    status: !task.status || task.status === 'pending' ? 'waiting' : task.status,
  }));
}

/** The statuses of a part that has not started: as planned (`pending`), or as the split pass stores it (`waiting`). */
const NOT_STARTED_STATUSES: readonly SubtaskStatus[] = ['pending', 'waiting'];

/** True when the part has started. Only a part that has not started may change or go; a started part is taken as stored. */
export function hasStarted(task: Pick<Subtask, 'status'>): boolean {
  return Boolean(task.status) && !NOT_STARTED_STATUSES.includes(task.status);
}

/** A run with a parent is a subtask. */
export function isSubtask(run: { parentRunId?: number | null }): boolean {
  return typeof run.parentRunId === 'number';
}

/** An epic is a top-level run whose plan split: `epicAt` marks it. */
export function isEpic(run: { parentRunId?: number | null; epicAt?: string | null }): boolean {
  return !isSubtask(run) && typeof run.epicAt === 'string' && run.epicAt !== '';
}

/** A task whose work no longer holds up the tasks that depend on it. */
export function settled(task: Pick<Subtask, 'status'>): boolean {
  return task.status === 'merged' || task.status === 'skipped';
}

/** The ids a task still waits for. */
export function unmetDepends<T extends Pick<Subtask, 'id' | 'depends' | 'status'>>(task: T, tasks: T[]): string[] {
  return task.depends.filter((id) => {
    const found = tasks.find((item) => item.id === id);
    return !found || !settled(found);
  });
}

/** The blocked tasks that `task` depends on, directly or through other unsettled tasks. */
function blockedAncestors(task: Subtask, tasks: Subtask[]): string[] {
  const seen = new Set<string>();
  const blocked: string[] = [];
  const queue = [...task.depends];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const found = tasks.find((item) => item.id === id);
    if (seen.has(id) || !found || settled(found)) continue;
    seen.add(id);
    if (found.status === 'blocked') blocked.push(id);
    queue.push(...found.depends);
  }
  return blocked;
}

/** The waiting tasks that may start now: every dependency is settled and none is behind a blocked task, up to `parallel` tasks at a time. */
export function readyTasks<T extends Subtask>(tasks: T[], parallel: number): T[] {
  const free = Math.max(0, parallel - tasks.filter((task) => task.status === 'running').length);
  return tasks
    .filter(
      (task) =>
        task.status === 'waiting' &&
        unmetDepends(task, tasks).length === 0 &&
        blockedAncestors(task, tasks).length === 0,
    )
    .slice(0, free);
}

/** The words of a task or part that waits for a place; `held` is the places held on the whole server. */
export function placeWaitNote(held: number): string {
  return `waits for a free place: ${held} of RUNS_PARALLEL`;
}

/** What a waiting task waits for: a blocked task, the tasks it depends on, or a free place (the words take `held`). Never a settled task. */
export function waitNote<T extends Subtask>(task: T, tasks: T[], held: number): string {
  const blocked = blockedAncestors(task, tasks);
  if (blocked.length > 0) return `waiting for ${blocked.join(', ')}, which is blocked`;
  const unmet = unmetDepends(task, tasks);
  if (unmet.length > 0) return `waiting for ${unmet.join(', ')}`;
  return placeWaitNote(held);
}

/** The task's own run, as far as its shown state needs it. */
export interface TaskRunState {
  state: RunState;
  stateReason?: StateReason | null;
  outcome?: RunOutcome | null;
  currentStep: string;
}

/** The status a task's own run gives it: its state, and for a waiting run what it waits on. */
export function runTaskStatus(run: TaskRunState): SubtaskStatus {
  const reason = run.stateReason;
  switch (run.state) {
    case 'done':
      return run.outcome === 'merged' || run.outcome === 'skipped' ? run.outcome : 'blocked';
    case 'failed':
    case 'stopped':
      return 'blocked';
    case 'waiting':
      return waitingTaskStatus(run.currentStep, reason);
    case 'working':
      return 'running';
  }
}

/** A run that waits for its merge is green; one that waits for a person to clear a stop is blocked; a run that asked a question at requirements waits. */
function waitingTaskStatus(step: string, reason: StateReason | null | undefined): SubtaskStatus {
  if (waitsOnMerge('waiting', reason)) return 'green';
  if (blockedOnPerson('waiting', reason)) return 'blocked';
  const asks = reason && reason.code !== REASON.returned && reason.on !== 'place';
  return step === 'requirements' && asks ? 'waiting' : 'running';
}

/** The state every page shows for a task. A task the parent closed keeps its stored status; any other task with a run shows that run's own state; one without a run waits. */
export function shownTaskState<T extends Subtask>(task: T, run?: TaskRunState): SubtaskStatus {
  if (settled(task)) return task.status;
  return run ? runTaskStatus(run) : 'waiting';
}

/** The wait of a running task, from its own run's reason: needs, a question to the planner, an agent limit or a host outage with its next try. Undefined when the run does not wait. */
export function runWaitNote(
  task: Pick<Subtask, 'id'>,
  run: { state: RunState; stateReason?: StateReason | null },
): string | undefined {
  const reason = run.stateReason;
  if (run.state !== 'waiting' || !reason) return undefined;
  const next = (at?: string): string => (at ? `; next try at ${at}` : '');
  switch (reason.code) {
    case ERROR_CODES.SUBTASK_WAITING:
      return `${task.id} ${reason.message.replace(/(^|; )waiting for /g, '$1waits for ')}`;
    case REASON.asksPlanner:
      return plannerWaitNote(task.id, reason.message);
    case NEEDS_ANSWERS:
      return `${task.id} waits for a person`;
    case ERROR_CODES.RUNTIME_LIMIT:
      return `${task.id} waits for the agent limit${next(reason.limit?.resumesAt)}`;
    case ERROR_CODES.HOST_UNAVAILABLE:
      return `${task.id} waits for the code host${next(reason.retryAt)}`;
    default:
      return undefined;
  }
}

/** A planner that can hold a question of a run: the epic's or the backlog's. */
export type Planner = 'epic' | 'backlog';

/** The words of a wait on these planners, stored as the wait's message. */
export function plannerWords(planners: readonly Planner[]): string {
  const backlog = planners.includes('backlog');
  if (!backlog) return "waiting for the epic's planner";
  return planners.includes('epic')
    ? "waiting for the epic's planner and the backlog planner"
    : 'waiting for the backlog planner';
}

/** The planners a stored wait message names. Any message that does not name the backlog's planner, the ask forms included, names the epic's. */
export function plannersInWords(message: string): Planner[] {
  const status = message.split(':', 1)[0];
  const backlog = status.includes('backlog planner');
  return [
    ...(!backlog || status.includes("epic's planner") ? (['epic'] as const) : []),
    ...(backlog ? (['backlog'] as const) : []),
  ];
}

function plannerWaitNote(id: string, message: string): string {
  const planners = plannersInWords(message);
  if (message.startsWith('waiting for ') && planners.includes('backlog')) {
    return `${id} asks ${planners.includes('epic') ? 'the planner of the parent and ' : ''}the backlog's planner`;
  }
  const status = message.split(':', 1)[0];
  const own = status.endsWith(ASKS_PLANNER_WORDS);
  const destination = own ? 'its own planner' : 'the planner of the parent';
  const marker = own ? ASKS_PLANNER_WORDS : 'asks the planner of the parent';
  const start = status.endsWith(marker) ? message.indexOf(marker) : -1;
  const text = (start < 0 ? message : message.slice(start + marker.length)).replace(/^:\s*/, '').trim();
  return `${id} asks ${destination}${text ? `: ${text}` : ''}`;
}

/** `4/7 merged · 2 running · 1 waiting`. A count of zero is left out. */
export function statusLine<T extends Subtask>(tasks: T[]): string {
  const count = (status: SubtaskStatus): number => tasks.filter((task) => task.status === status).length;
  const parts = [`${count('merged')}/${tasks.length} merged`];
  for (const status of ['running', 'green', 'waiting', 'blocked', 'skipped'] as const) {
    if (count(status) > 0) {
      parts.push(`${count(status)} ${status}`);
    }
  }
  return parts.join(' · ');
}

/** `Split: 7 tasks · 5 merged · 2 running`. The running count is left out when no task runs. */
export function splitLine(tasks: Subtask[]): string {
  const running = tasks.filter((task) => task.status === 'running').length;
  const merged = tasks.filter((task) => task.status === 'merged').length;
  return ['Split: ' + tasks.length + ' tasks', `${merged} merged`, ...(running > 0 ? [`${running} running`] : [])].join(
    ' · ',
  );
}
