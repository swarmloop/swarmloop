import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import type { FlowView, RunSummary, TaskEntry } from '../../contract/api';
import type { LiveChange } from '../../live/change';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { FlowRepository } from '../../history/documents/flow.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunWaitLog } from '../../history/waits/run-wait.log';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { PipelineService } from '../../pipeline/pipeline.service';
import { parseSubtasks, runWaitNote, SUBTASKS_KIND, unmetDepends } from '../../contract/steps/subtask';
import type { EtaSummary } from '../../pipeline/eta-summary';
import { taskView } from '../run-view/visits/documents';
import { latest } from '../run-view/flow/flow';
import { liveRunOf, runViewEta, taskEtas } from '../run-view/run-eta';
import { relaunchSteps } from '../run-view/flow/relaunch';
import { proofMet, TASK_LINE_DOCUMENT_KINDS, taskRuns, type StoredLine } from '../run-view/flow/task-runs';

export interface TaskSources {
  visits: VisitRepository;
  documents: DocumentRepository;
  flows: FlowRepository;
  commands: CommandRepository;
  pipeline: PipelineService;
  config: AppConfig;
  clock: Clock;
  waitLog: RunWaitLog;
  etaSummary: EtaSummary;
}

/** The part of a run page that a subtask's change moves. */
export const TASK_SECTION_KEYS = ['tasks', 'taskLine', 'mergeQueue', 'decisions', 'eta', 'epic'] as const;

export type TaskSection = Pick<FlowView, (typeof TASK_SECTION_KEYS)[number]>;

/** The tasks of the run page and the ETA of the run, from one reading of the waits, so the header and the Tasks section agree. */
export async function tasksAndEta(
  sources: TaskSources,
  run: RunEntity,
  documents: DocumentEntity[],
  children: RunEntity[],
  own: Pick<FlowView, 'state' | 'stateReason' | 'outcome'>,
): Promise<Pick<FlowView, 'tasks' | 'taskLine' | 'mergeQueue' | 'decisions' | 'eta'>> {
  await sources.waitLog.settled();
  const table = await sources.etaSummary.table();
  const waits = await sources.waitLog.waitsOf([run.id, ...children.map((child) => child.id)]);
  const relaunches = await relaunchSteps(sources.flows, sources.visits, [
    run.id,
    ...children.filter((child) => child.status !== 'done').map((child) => child.id),
  ]);
  const { runs, lives } = await taskRuns(
    sources.visits,
    children,
    documents,
    sources.pipeline,
    { documents: sources.documents, commands: sources.commands },
    waits,
    relaunches,
  );
  const plan = parseSubtasks(latest(documents, SUBTASKS_KIND));
  const now = sources.clock.now();
  const parallel = sources.config.env.SUBTASKS_PARALLEL;
  const eta = runViewEta(
    liveRunOf(run, own, waits.get(run.id) ?? [], relaunches.get(run.id)),
    plan,
    lives,
    table,
    parallel,
    now,
  );
  return {
    ...taskView(documents, run.currentStep, runs, taskEtas(plan, lives, table, now)),
    ...(eta ? { eta } : {}),
  };
}

/** The task section a page holds. */
export function sectionOf(page: FlowView): TaskSection {
  return Object.fromEntries(TASK_SECTION_KEYS.filter((key) => key in page).map((key) => [key, page[key]]));
}

const ESTIMATED = ['running', 'waiting', 'pending'];

/** A task's note: the live wait of its run, else the note it has, unless that was a wait the run no longer has. */
function noteOf(line: TaskEntry, run: Pick<RunSummary, 'state' | 'stateReason'>): string | undefined {
  const live = runWaitNote(line, run);
  const waited = line.note?.startsWith(`${line.id} waits for `) || line.note?.startsWith(`${line.id} asks `);
  return live ?? (waited ? undefined : line.note);
}

/** A change that can move what only the documents of a subtask's run give its line: a visit, or a document of the kinds the line shows. */
export function movesStoredLine(change: LiveChange): boolean {
  return change.kind === 'visit' || (change.kind === 'document' && TASK_LINE_DOCUMENT_KINDS.includes(change.document));
}

/**
 * A task's line from the list row of its own run. What only the run's documents give, the note of an interrupted visit
 * and the files of its result, comes from `stored` when it was read for this change, else stays as the line has it.
 */
function lineFromRow(line: TaskEntry, row: RunSummary, stored?: StoredLine): TaskEntry {
  const status = row.task?.status ?? line.status;
  const { interruption, files } = stored ?? { interruption: line.run?.interruption, files: line.run?.result?.files };
  const { id, index, title, files: planned, proof, depends } = line;
  return {
    id,
    index,
    title,
    files: planned,
    proof,
    depends,
    status,
    ...(row.eta && ESTIMATED.includes(status) ? { eta: row.eta } : {}),
    note: noteOf(line, row),
    run: {
      key: row.key,
      state: row.state,
      stateReason: row.stateReason,
      outcome: row.outcome,
      currentStep: row.currentStep,
      usd: row.usd,
      durationMs: row.durationMs,
      ...(interruption ? { interruption } : {}),
      ...(files ? { result: { files, proofMet: proofMet(row) } } : {}),
    },
  };
}

/** What a waiting task still waits for, by the titles of the tasks it depends on, from the statuses the lines show. */
function withWaits(lines: TaskEntry[]): TaskEntry[] {
  const titles = new Map(lines.map((line) => [line.id, line.title]));
  return lines.map(({ waitsFor: _, ...line }) =>
    line.status === 'waiting' || line.status === 'pending'
      ? { ...line, waitsFor: unmetDepends(line, lines).map((id) => titles.get(id) ?? id) }
      : line,
  );
}

/**
 * The task section after the changes of the subtasks of a run: each changed subtask's line is laid from its list row
 * over the section the page has, and the waits, the merge queue and the figures of the epic follow from the lines and the
 * epic's own row. Reads no document. The section the page has when no line differs; null when a subtask is gone or not
 * in the section, so the section is built whole.
 */
export function taskSectionFromRows(
  page: FlowView,
  parent: string,
  changes: LiveChange[],
  rows: RunSummary[],
  stored: ReadonlyMap<string, StoredLine>,
): TaskSection | null {
  if (!page.tasks || changes.some((change) => change.kind === 'removed')) {
    return null;
  }
  const lines = [...page.tasks];
  for (const key of new Set(changes.map((change) => change.key))) {
    const row = rows.find((item) => item.key === key && item.parentKey === parent);
    const index = lines.findIndex((line) => line.id === row?.taskId);
    if (!row || index < 0) {
      return null;
    }
    lines[index] = lineFromRow(lines[index], row, stored.get(key));
  }
  const bare = ({ waitsFor: _, ...line }: TaskEntry): string => JSON.stringify(line);
  if (lines.every((line, index) => page.tasks?.[index] && bare(line) === bare(page.tasks[index]))) {
    return sectionOf(page);
  }
  const tasks = withWaits(lines);
  const queue = tasks.filter((line) => line.status === 'green').map(({ id, title }) => ({ id, title }));
  const own = rows.find((item) => item.key === parent);
  const eta = own ? own.eta : page.eta;
  const epic = own ? own.epic : page.epic;
  return {
    tasks,
    ...(page.taskLine ? { taskLine: page.taskLine } : {}),
    ...(queue.length > 0 ? { mergeQueue: queue } : {}),
    ...(page.decisions ? { decisions: page.decisions } : {}),
    ...(eta ? { eta } : {}),
    ...(epic ? { epic } : {}),
  };
}
