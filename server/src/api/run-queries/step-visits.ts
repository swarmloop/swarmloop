import type { Clock } from '../../core/clock';
import type { VisitView } from '../../contract/api';
import type { LiveSample } from '../../contract/views/live';
import type { RunEntity } from '../../history/entities';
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
  visits: Pick<VisitRepository, 'listStats'>;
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
  const previous = (await visits.listStats(run.id)).at(-1);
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

/** The visits of a step: the stored ones, then the one running now when the step is the current one. */
export async function stepVisits(
  deps: StepVisitDeps,
  sources: Parameters<typeof storedVisits>[0],
): Promise<VisitView[]> {
  const { run, name, stats } = sources;
  const visits = await Promise.all(
    (await storedVisits(sources)).map(async (visit) => ({
      ...visit,
      ...(await slowestPrepared(deps.events, run.id, visit.attemptId, visit.preparedMs)),
    })),
  );
  if (run.status === 'running' && run.currentStep === name) {
    visits.push(await runningVisit(deps, run, name, stats.at(-1)?.attempt ?? 0, deps.live?.samplesOf(run.key, name)));
  }
  return visits;
}
