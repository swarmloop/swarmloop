import type { DocumentEntity } from '../../../history/entities';
import type { FlowView, TaskEntry } from '../../../contract/api';
import type { DecisionView } from '../../../contract/views/run-brief';
import type { RunEta } from '../../../contract/views/eta';
import { readInterruption, type InterruptionNote } from '../../../contract/states/interruption';
import {
  parseSubtasks,
  runWaitNote,
  type Subtask,
  shownTaskState,
  splitLine,
  unmetDepends,
} from '../../../contract/steps/subtask';
import { STEPS, type StepName } from '../../../contract/steps/steps';
import { readPlan } from '../../../steps/plan/record';
import { readContract } from '../../../steps/shared/planning/contract-items';
import { composedReturn, handoffText } from '../../../steps/shared/visits/handoff';
import { latest } from '../status';
import { isResultKind } from '../../../agent-result/result-definition';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import type { LogEventReader } from '../../../contract/readable-log/events';
import { logMessages, type LogMessage } from '../../../contract/readable-log/readable-log';
import { logEventOfAnyRuntime, runtimeFor } from '../../../integrations/agent-runtime/agent-runtime.registry';

/** The documents a person reads: the stored result objects, the answer errors, the plan chat and the interruption notes are server records, left out. */
export function withoutServerRecords<T extends { kind: string }>(documents: T[]): T[] {
  return documents.filter(
    (document) =>
      !isResultKind(document.kind) &&
      document.kind !== ARTIFACTS.answerErrors.kind &&
      document.kind !== ARTIFACTS.planChat.kind &&
      document.kind !== 'interruption',
  );
}

/** The interruption note stored with the visit `statId`, or null when that visit has none. */
export function interruptionOf(documents: DocumentEntity[], statId: number): InterruptionNote | null {
  const found = documents
    .filter((document) => document.kind === 'interruption' && document.stepStatId === statId)
    .at(-1);
  return found ? readInterruption(found.body) : null;
}

export function belongsToVisit(
  document: DocumentEntity,
  statId: number,
  kinds: string[],
  latestVisit: boolean,
): boolean {
  if (!kinds.includes(document.kind)) {
    return false;
  }
  if (document.stepStatId === statId) {
    return true;
  }
  return latestVisit && document.stepStatId === 0 && document.kind !== 'error' && document.kind !== 'log';
}

export function withReturnNotes<T extends { attempt: number; documents: ReturnType<typeof documentView>[] }>(
  name: string,
  visits: T[],
  documents: DocumentEntity[],
  now: number,
): T[] {
  if (name !== 'implement' && name !== 'implement-improve') {
    return visits;
  }
  const last = visits.at(-1);
  const body = composedReturn(documents);
  if (!last || !body) {
    return visits;
  }
  const found = [...documents].reverse().find((document) => document.kind === 'return');
  last.documents = [
    found
      ? documentView(found)
      : { kind: 'return', attempt: last.attempt, body, createdAt: new Date(now).toISOString() },
    ...last.documents.filter((item) => item.kind !== 'return'),
  ];
  return visits;
}

export function documentView(document: DocumentEntity): {
  kind: string;
  attempt: number;
  body: string;
  createdAt: string;
} {
  const body = document.kind === ARTIFACTS.handoff.kind ? handoffText(document.body) : document.body;
  return { kind: document.kind, attempt: document.attempt, body, createdAt: document.createdAt };
}

/**
 * The reader of the runtime a visit ran on: a plan or review visit, or a failover launch, can run on another runtime than
 * the run's. A visit from before the runtime was kept names none, and its run's runtime may have changed since, so every
 * runtime is asked, as for any data that carries no runtime.
 */
export function visitLogReader(stat: { runtime: string | null }): LogEventReader {
  return stat.runtime ? runtimeFor(stat.runtime).logEvent : logEventOfAnyRuntime;
}

/** The visit's 'log' documents read into messages, from the same text the dashboard showed when it read them itself. */
export function visitLogMessages(documents: { kind: string; body: string }[], read: LogEventReader): LogMessage[] {
  const bodies = documents.filter((document) => document.kind === 'log').map((document) => document.body);
  return bodies.length === 0 ? [] : logMessages(bodies.join('\n'), read);
}

/** The plan's note of each task, by task id: what a task's note is when no live wait of its run replaces it. */
export type TaskNotes = ReadonlyMap<string, string>;

export function sourceNotes(documents: DocumentEntity[]): TaskNotes {
  const notes = parseSubtasks(latest(documents, 'subtasks')).flatMap((task): [string, string][] =>
    task.note ? [[task.id, task.note]] : [],
  );
  return new Map(notes);
}

/** Live waits replace stored waits; ordinary pass notes remain after a child resumes. */
export function shownNote(
  id: string,
  source: string | undefined,
  run: Parameters<typeof runWaitNote>[1] | undefined,
): string | undefined {
  if (!run) return source;
  const live = runWaitNote({ id }, run);
  const storedWait = source?.startsWith(`${id} waits for `) || source?.startsWith(`${id} asks `);
  return live ?? (storedWait ? undefined : source);
}

type WaitingLine = Pick<TaskEntry, 'id' | 'title' | 'depends' | 'status' | 'waitsFor'>;

/** What a waiting or pending task still waits for, by the titles of the tasks it depends on, from the statuses the lines show. */
export function withWaits<T extends WaitingLine>(lines: T[]): T[] {
  const titles = new Map(lines.map((line) => [line.id, line.title]));
  return lines.map(({ waitsFor: _, ...line }) =>
    line.status === 'waiting' || line.status === 'pending'
      ? ({ ...line, waitsFor: unmetDepends(line, lines).map((id) => titles.get(id) ?? id) } as T)
      : (line as unknown as T),
  );
}

/** The merge queue: the lines that are green, in line order. */
export function mergeQueueOf(lines: Pick<TaskEntry, 'id' | 'title' | 'status'>[]): { id: string; title: string }[] {
  return lines.filter((line) => line.status === 'green').map(({ id, title }) => ({ id, title }));
}

/** The tasks plan-improve approved, in plan order. Empty for a run that does not split. */
export function taskEntries(
  documents: DocumentEntity[],
  children: TaskRuns = new Map(),
  etas: ReadonlyMap<string, RunEta> = new Map(),
): TaskEntry[] {
  if (readPlan(latest(documents, 'requirements'))?.decision !== 'approve') {
    return [];
  }
  const tasks = parseSubtasks(latest(documents, 'subtasks'));
  return withWaits(
    tasks.map((task, index) => {
      const run = children.get(task.id);
      return {
        id: task.id,
        index,
        title: task.title,
        files: task.files,
        proof: task.proof,
        depends: task.depends,
        status: shownTaskState(task, run),
        ...(etas.has(task.id) ? { eta: etas.get(task.id) } : {}),
        note: shownNote(task.id, task.note, run),
        ...(run ? { run } : {}),
      };
    }),
  );
}

/** The one-line status of a split run's tasks, once the run is at implement or past it. */
export function taskLine(documents: DocumentEntity[], currentStep: string): string | null {
  const tasks = parseSubtasks(latest(documents, 'subtasks'));
  const reached = STEPS.indexOf(currentStep as StepName) >= STEPS.indexOf('implement');
  return tasks.length > 0 && reached && taskEntries(documents).length > 0 ? splitLine(tasks) : null;
}

/** The decisions of the contract, each with its task's title and the contract item it names, when it names one. */
export function decisionsOf(contract: string | null, tasks: Subtask[]): DecisionView[] {
  const { items, decisions } = readContract(contract ?? '');
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const ids = items.map((item) => item.id).filter((id) => id !== '');
  return decisions.map((decision) => {
    const item = ids.find((id) => decision.text.startsWith(`${id}: `)) ?? null;
    return {
      task: decision.task ? (titles.get(decision.task) ?? decision.task) : 'Plan',
      at: decision.at,
      text: item ? decision.text.slice(item.length + 2) : decision.text,
      taskId: decision.task,
      item,
    };
  });
}

/** The own run of each task, by task id. */
export type TaskRuns = Map<string, NonNullable<TaskEntry['run']>>;

/** The `tasks`, `taskLine` and `mergeQueue` of a flow view. Empty for a run that does not split. */
export function taskView(
  documents: DocumentEntity[],
  currentStep: string,
  children: TaskRuns = new Map(),
  etas: ReadonlyMap<string, RunEta> = new Map(),
): Pick<FlowView, 'tasks' | 'taskLine' | 'mergeQueue'> {
  const tasks = taskEntries(documents, children, etas);
  const line = taskLine(documents, currentStep);
  const queue = mergeQueueOf(tasks);
  return {
    ...(tasks.length > 0 ? { tasks } : {}),
    ...(line ? { taskLine: line } : {}),
    ...(tasks.length > 0 && queue.length > 0 ? { mergeQueue: queue } : {}),
  };
}
