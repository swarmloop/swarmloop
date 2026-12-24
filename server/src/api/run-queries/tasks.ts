import type { Clock } from '../../core/clock';
import type { FlowView, RunSummary, TaskEntry } from '../../contract/api';
import type { LiveChange } from '../../live/change';
import type { DocumentEntity, RunEntity } from '../../history/entities';
import type { RunRow } from '../../history/runs/reads/listed-runs';
import type { CommandRepository } from '../../history/commands/command.repository';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { PipelineService } from '../../pipeline/pipeline.service';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import type { EtaSummary } from '../../pipeline/eta-summary';
import { mergeQueueOf, shownNote, taskView, withWaits, type TaskNotes } from '../run-view/visits/documents';
import { latest } from '../run-view/flow/flow';
import { storedEta } from '../../history/kept-figures/run-eta.store';
import type { RunEta } from '../../contract/views/eta';
import { taskEtas } from '../run-view/run-eta';
import { proofMet, TASK_LINE_DOCUMENT_KINDS, taskRuns, type StoredLine } from '../run-view/flow/task-runs';

export interface TaskSources {
  visits: VisitRepository;
  documents: DocumentRepository;
  commands: CommandRepository;
  pipeline: PipelineService;
  clock: Clock;
  etaSummary: EtaSummary;
}

/** The part of a run page that a subtask's change moves. */
export const TASK_SECTION_KEYS = ['tasks', 'taskLine', 'mergeQueue', 'eta', 'epic'] as const;

export type TaskSection = Pick<FlowView, (typeof TASK_SECTION_KEYS)[number]>;

/** The tasks of the run page and the ETA of the run, from the estimates stored on the runs, so the header and the Tasks section agree. */
export async function tasksAndEta(
  sources: TaskSources,
  run: RunRow,
  documents: DocumentEntity[],
  children: RunEntity[],
): Promise<Pick<FlowView, 'tasks' | 'taskLine' | 'mergeQueue' | 'eta'>> {
  const table = await sources.etaSummary.table();
  const runs = await taskRuns(sources.visits, children, documents, sources.pipeline, {
    documents: sources.documents,
    commands: sources.commands,
  });
  const plan = parseSubtasks(latest(documents, SUBTASKS_KIND));
  const now = sources.clock.now();
  const etas = new Map<string, RunEta>();
  for (const child of children) {
    const eta = storedEta(child.eta, now);
    if (child.taskId && eta) etas.set(child.taskId, eta);
  }
  const eta = storedEta(run.eta, now);
  return {
    ...taskView(documents, run.currentStep, runs, taskEtas(plan, runs, etas, table, now)),
    ...(eta ? { eta } : {}),
  };
}

/** The task section a page holds. */
export function sectionOf(page: FlowView): TaskSection {
  return Object.fromEntries(TASK_SECTION_KEYS.filter((key) => key in page).map((key) => [key, page[key]]));
}

const ESTIMATED = ['running', 'waiting', 'pending'];

/** A change that can move what only the documents of a subtask's run give its line: a visit, or a document of the kinds the line shows. */
export function movesStoredLine(change: LiveChange): boolean {
  return change.kind === 'visit' || (change.kind === 'document' && TASK_LINE_DOCUMENT_KINDS.includes(change.document));
}

/**
 * A task's line from the list row of its own run. What only the run's documents give, the note of an interrupted visit
 * and the files of its result, comes from `stored` when it was read for this change, else stays as the line has it.
 */
function lineFromRow(line: TaskEntry, row: RunSummary, note: string | undefined, stored?: StoredLine): TaskEntry {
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
    note: shownNote(line.id, note, row),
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

/**
 * The task section after the changes of the subtasks of a run: each changed subtask's line is laid from its list row
 * over the section the page has, and the waits, the merge queue and the figures of the epic follow from the lines and the
 * epic's own row. `notes` are the plan's notes the page was built with, and `workedMs` the time the epic's tasks' agents
 * worked, which its row does not hold. Reads no document. The section the page has when no line differs; null when a
 * subtask is gone or not in the section, so the section is built whole.
 */
export function taskSectionFromRows(
  page: FlowView,
  notes: TaskNotes,
  parent: string,
  workedMs: number,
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
    lines[index] = lineFromRow(lines[index], row, notes.get(lines[index].id), stored.get(key));
  }
  const bare = ({ waitsFor: _, ...line }: TaskEntry): string => JSON.stringify(line);
  if (lines.every((line, index) => page.tasks?.[index] && bare(line) === bare(page.tasks[index]))) {
    return withWorked(sectionOf(page), workedMs);
  }
  const tasks = withWaits(lines);
  const queue = mergeQueueOf(tasks);
  const own = rows.find((item) => item.key === parent);
  const eta = own ? own.eta : page.eta;
  const epic = own ? own.epic : page.epic;
  return {
    tasks,
    ...(page.taskLine ? { taskLine: page.taskLine } : {}),
    ...(queue.length > 0 ? { mergeQueue: queue } : {}),
    ...(eta ? { eta } : {}),
    ...(epic ? { epic: { ...epic, workedMs } } : {}),
  };
}

/** The section with the time the epic's tasks' agents worked laid over its epic, when it has one. */
function withWorked(section: TaskSection, workedMs: number): TaskSection {
  return section.epic ? { ...section, epic: { ...section.epic, workedMs } } : section;
}
