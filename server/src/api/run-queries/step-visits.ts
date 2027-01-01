import type { Clock } from '../../core/clock';
import type { VisitView } from '../../contract/api';
import type { LiveSample } from '../../contract/views/live';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type { LiveHub } from '../../live/live.hub';
import type { VisitRepository } from '../../history/visits/visit.repository';
import type { PipelineService } from '../../pipeline/pipeline.service';
import type { LatestRow } from '../../history/step-status';
import { liveVisit } from '../run-view/visits/live';
import { withSlowestPrepared } from '../run-view/visits/prepared-wait';
import { storedVisits } from '../run-view/visits/stored-visits';
import { visitLive } from '../run-view/stored-status';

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
  last?: Pick<StepStatEntity, 'finishedAt'> | null,
): Promise<VisitView> {
  // The caller that has read the run's visits hands over the last one; else it is read here.
  const previous = last === undefined ? await visits.lastStat(run.id) : last;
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
  sources: StoredVisitSources,
  stat: StepStatEntity,
  last: boolean,
): Promise<VisitView> {
  const documents = last ? sources.documents : sources.documents.filter((document) => document.stepStatId !== 0);
  const [visit] = await storedVisits({ ...sources, stats: [stat], documents });
  return visit;
}

/** The stored visits of a step, one per visit row. */
export async function storedStepVisits(deps: StepVisitDeps, sources: StoredVisitSources): Promise<VisitView[]> {
  const { stats } = sources;
  const visits = await Promise.all(
    stats.map((stat, index) => oneStoredVisit(sources, stat, index === stats.length - 1)),
  );
  return withSlowestPrepared(deps.events, sources.run.id, visits);
}

/** The visit that runs now, when the newest row of the step says it is live (stored-status.ts visitLive); null otherwise. */
export async function runningStepVisit(
  deps: StepVisitDeps,
  run: RunEntity,
  name: string,
  row: LatestRow | undefined,
  stats: StepStatEntity[],
  last?: Pick<StepStatEntity, 'finishedAt'> | null,
): Promise<VisitView | null> {
  return visitLive(name, row, run)
    ? runningVisit(deps, run, name, stats.at(-1)?.attempt ?? 0, deps.live?.samplesOf(run.key, name), last)
    : null;
}
