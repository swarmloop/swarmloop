import type { Clock } from '../../core/clock';
import type { VisitView } from '../../contract/api';
import type { LiveSample } from '../../contract/views/live';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type { LiveHub } from '../../live/live.hub';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { PipelineService } from '../../pipeline/pipeline.service';
import { liveVisit } from '../run-view/visits/live';
import { slowestPrepared } from '../run-view/visits/prepared-wait';
import { storedVisits } from '../run-view/visits/stored-visits';

/** What the visits of one step are built from, read of the service that builds the step. */
export interface StepVisitDeps {
  events: Pick<StepEventLog, 'launchState' | 'openCommand' | 'slowestBefore' | 'startedAt'>;
  clock: Clock;
  pipeline: Pick<PipelineService, 'claimed'>;
  /** The visits of a run: the one before a live visit ends where its wait begins. */
  visits: Pick<VisitRepository, 'lastStat'>;
  live?: Pick<LiveHub, 'samplesOf'>;
}

/** True while the code-review step runs, so its reviewers write the run's active attempt. */
export function reviewRunning({ pipeline }: StepVisitDeps, run: RunEntity): boolean {
  return (run.status === 'running' || pipeline.claimed(run.key)) && run.currentStep === 'code-review';
}

export async function runningVisit(
  { events, clock, visits }: StepVisitDeps,
  run: RunEntity,
  name: string,
  previousAttempt: number,
  samples?: LiveSample[],
): Promise<VisitView> {
  const previous = await visits.lastStat(run.id);
  return liveVisit(
    events,
    run.id,
    runtimeFor(run.runtime).logEvent,
    name,
    run.activeAttempt,
    previousAttempt,
    run.updatedAt,
    clock.now(),
    samples,
    previous?.finishedAt ?? null,
  );
}

/** What the stored visits of a step are built from. */
export type StoredVisitSources = Parameters<typeof storedVisits>[0];

/**
 * The view of one stored visit of a step. Documents that belong to no visit go only to the last one, so a visit that
 * is not the last gets none of them.
 */
export async function oneStoredVisit(
  deps: StepVisitDeps,
  sources: StoredVisitSources,
  stat: StepStatEntity,
  last: boolean,
): Promise<VisitView> {
  const documents = last ? sources.documents : sources.documents.filter((document) => document.stepStatId !== 0);
  const [visit] = await storedVisits({ ...sources, stats: [stat], documents });
  return { ...visit, ...(await slowestPrepared(deps.events, sources.run.id, visit.attemptId, visit.preparedMs)) };
}

/** The stored visits of a step, one per visit row. */
export function storedStepVisits(deps: StepVisitDeps, sources: StoredVisitSources): Promise<VisitView[]> {
  const { stats } = sources;
  return Promise.all(stats.map((stat, index) => oneStoredVisit(deps, sources, stat, index === stats.length - 1)));
}

/** The visit that runs now, when the step is the current one of a running run; null otherwise. */
export async function runningStepVisit(
  deps: StepVisitDeps,
  run: RunEntity,
  name: string,
  stats: StepStatEntity[],
): Promise<VisitView | null> {
  return run.status === 'running' && run.currentStep === name
    ? runningVisit(deps, run, name, stats.at(-1)?.attempt ?? 0, deps.live?.samplesOf(run.key, name))
    : null;
}
