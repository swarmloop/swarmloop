import type { AgentCallRepository } from '../../../history/agent-calls/agent-call.repository';
import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import { spendLookup } from '../../../steps/shared/limits/run-spend';
import type { TaskEntry } from '../../../contract/api';
import { blockedOnPerson, waitsOnMerge } from '../../../contract/states/waits';
import { parsePaths } from '../../../git/commit-paths';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { interruptionOf, taskEntries, type TaskRuns } from '../visits/documents';
import type { LiveRun } from '../../../eta/eta.types';
import type { RunWaitEntity } from '../../../history/waits/run-wait.entity';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { ownStates, type OwnState, type StateSources } from '../own-state';
import { liveRunOf } from '../run-eta';

type Result = NonNullable<NonNullable<TaskEntry['run']>['result']>;

/** Whether a task's proof held: its checks, review and CI passed when its run is ready to merge or merged; failed when it waits on a person to clear a stop or failed. */
function proofMet({ state, stateReason, outcome }: OwnState): boolean | null {
  if (waitsOnMerge(state, stateReason) || outcome === 'merged') return true;
  return blockedOnPerson(state, stateReason) || state === 'failed' ? false : null;
}

/** What a task changed, once its run has a merge request: the merged files, else the paths of its commit. */
function resultOf(documents: DocumentEntity[], own: OwnState): Result | null {
  const body = (kind: string) => documents.find((document) => document.kind === kind)?.body;
  if (body(ARTIFACTS.mergeRequest.kind) === undefined) {
    return null;
  }
  const merged = body(ARTIFACTS.mergedFiles.kind);
  const files =
    merged !== undefined
      ? merged.split('\n').filter(Boolean)
      : parsePaths(body(ARTIFACTS.commit.kind) ?? '').map((planned) => planned.path);
  return { files, proofMet: proofMet(own) };
}

/** The own run of each task, as the run page shows it and as the estimate reads it. */
interface TaskRunViews {
  runs: TaskRuns;
  lives: Map<string, LiveRun>;
}

/** The own run of each task of a split run, with its state, step, spend and time. The state is read as the run list reads it. */
export async function taskRuns(
  runs: RunRepository,
  visits: Pick<VisitRepository, 'latestVisits'>,
  calls: Pick<AgentCallRepository, 'spendOfRuns'>,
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
  const durations = await runs.durationByRun(rows.map((row) => row.id));
  const planned = rows.filter((child) => child.taskId && tasks.some((task) => task.id === child.taskId));
  const states = await ownStates(sources, planned, (key) => pipeline.claimed(key));
  const stored = await sources.documents.latestDocuments(
    planned.map((child) => child.id),
    ['interruption', ARTIFACTS.mergeRequest.kind, ARTIFACTS.mergedFiles.kind, ARTIFACTS.commit.kind],
  );
  const usdOf = await spendLookup(planned, calls);
  const latestVisits = await visits.latestVisits(planned.map((child) => child.id));
  for (const child of planned) {
    const own = states.get(child.key);
    if (child.taskId && own) {
      const last = latestVisits.get(child.id);
      const childDocuments = stored.filter((document) => document.runId === child.id);
      const note = last?.killReason === 'process died' ? interruptionOf(childDocuments, last.id) : null;
      const result = resultOf(childDocuments, own);
      lives.set(child.taskId, liveRunOf(child, own, waits.get(child.id) ?? [], relaunches.get(child.id)));
      children.set(child.taskId, {
        key: child.key,
        state: own.state,
        stateReason: own.stateReason,
        outcome: own.outcome,
        currentStep: child.currentStep,
        usd: usdOf(child),
        durationMs: durations.get(child.id) ?? 0,
        ...(note ? { interruption: note } : {}),
        ...(result ? { result } : {}),
      });
    }
  }
  return { runs: children, lives };
}
