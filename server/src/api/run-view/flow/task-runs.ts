import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import type { InterruptionNote } from '../../../contract/states/interruption';
import { blockedOnPerson, waitsOnMerge } from '../../../contract/states/waits';
import { parsePaths } from '../../../git/commit-paths';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { interruptionOf, taskEntries, type TaskRuns } from '../visits/documents';
import type { LiveRun } from '../../../eta/eta.types';
import type { RunWaitEntity } from '../../../history/waits/run-wait.entity';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { ownStates, type OwnState, type StateSources } from '../own-state';
import { liveRunOf } from '../run-eta';

/** Whether a task's proof held: its checks, review and CI passed when its run is ready to merge or merged; failed when it waits on a person to clear a stop or failed. */
export function proofMet({ state, stateReason, outcome }: OwnState): boolean | null {
  if (waitsOnMerge(state, stateReason) || outcome === 'merged') return true;
  return blockedOnPerson(state, stateReason) || state === 'failed' ? false : null;
}

/** What a task changed, once its run has a merge request: the merged files, else the paths of its commit. */
function resultFiles(documents: DocumentEntity[]): string[] | null {
  const body = (kind: string) => documents.find((document) => document.kind === kind)?.body;
  if (body(ARTIFACTS.mergeRequest.kind) === undefined) {
    return null;
  }
  const merged = body(ARTIFACTS.mergedFiles.kind);
  return merged !== undefined
    ? merged.split('\n').filter(Boolean)
    : parsePaths(body(ARTIFACTS.commit.kind) ?? '').map((planned) => planned.path);
}

/** The documents of a subtask's run that its line in the task section shows: its merge request, its files and the note of an interrupted visit. */
export const TASK_LINE_DOCUMENT_KINDS = [
  'interruption',
  ARTIFACTS.mergeRequest.kind,
  ARTIFACTS.mergedFiles.kind,
  ARTIFACTS.commit.kind,
];

/** The own run of each task, as the run page shows it and as the estimate reads it. */
interface TaskRunViews {
  runs: TaskRuns;
  lives: Map<string, LiveRun>;
}

/** The own run of each task of a split run, with its state, step, spend and time. The state is read as the run list reads it. */
export async function taskRuns(
  visits: Pick<VisitRepository, 'latestVisits'>,
  rows: RunEntity[],
  documents: DocumentEntity[],
  pipeline: PipelineService,
  sources: StateSources & { documents: Pick<DocumentRepository, 'latestDocuments'> },
  waits: ReadonlyMap<number, RunWaitEntity[]>,
  relaunches: ReadonlyMap<number, string[]>,
): Promise<TaskRunViews> {
  const children: TaskRuns = new Map();
  const lives = new Map<string, LiveRun>();
  const tasks = taskEntries(documents);
  if (tasks.length === 0) {
    return { runs: children, lives };
  }
  const planned = rows.filter((child) => child.taskId && tasks.some((task) => task.id === child.taskId));
  const states = await ownStates(sources, planned, (key) => pipeline.claimed(key));
  const stored = await storedLines(visits, sources.documents, planned);
  for (const child of planned) {
    const own = states.get(child.key);
    if (child.taskId && own) {
      const { interruption, files } = stored.get(child.key) ?? {};
      lives.set(child.taskId, liveRunOf(child, own, waits.get(child.id) ?? [], relaunches.get(child.id)));
      children.set(child.taskId, {
        key: child.key,
        state: own.state,
        stateReason: own.stateReason,
        outcome: own.outcome,
        currentStep: child.currentStep,
        usd: child.spentUsd,
        durationMs: child.activeMs,
        ...(interruption ? { interruption } : {}),
        ...(files ? { result: { files, proofMet: proofMet(own) } } : {}),
      });
    }
  }
  return { runs: children, lives };
}

/** What only the documents of a subtask's run give its line: the note of an interrupted latest visit and the files it changed. */
export interface StoredLine {
  interruption?: InterruptionNote;
  files?: string[];
}

/** The stored part of the lines of these runs, by run key, from their latest documents of the kinds the line shows and their latest visit. */
export async function storedLines(
  visits: Pick<VisitRepository, 'latestVisits'>,
  documents: Pick<DocumentRepository, 'latestDocuments'>,
  runs: RunEntity[],
): Promise<Map<string, StoredLine>> {
  const ids = runs.map((run) => run.id);
  const stored = await documents.latestDocuments(ids, TASK_LINE_DOCUMENT_KINDS);
  const latestVisits = await visits.latestVisits(ids);
  return new Map(
    runs.map((run) => {
      const own = stored.filter((document) => document.runId === run.id);
      const last = latestVisits.get(run.id);
      const note = last?.killReason === 'process died' ? interruptionOf(own, last.id) : null;
      const files = resultFiles(own);
      return [run.key, { ...(note ? { interruption: note } : {}), ...(files ? { files } : {}) }];
    }),
  );
}
