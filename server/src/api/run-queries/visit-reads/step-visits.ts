import type { AppConfig } from '../../../config/env/env';
import type { Clock } from '../../../core/clock';
import type { VisitView } from '../../../contract/api';
import type { LiveSample } from '../../../contract/views/live';
import type { RunEntity } from '../../../history/entities';
import { root } from '../../../history/files/run-paths';
import type { LiveHub } from '../../../live/live.hub';
import type { PipelineService } from '../../../pipeline/pipeline.service';
import { liveVisit } from '../../run-view/visits/live';
import { storedVisits } from '../../run-view/visits/stored-visits';

/** What the visits of one step are built from, read of the service that builds the step. */
export interface StepVisitDeps {
  config: AppConfig;
  clock: Clock;
  pipeline: Pick<PipelineService, 'claimed'>;
  live?: Pick<LiveHub, 'samplesOf'>;
}

/** True while the code-review step runs, so its reviewers write the run's active attempt. */
export function reviewRunning({ pipeline }: StepVisitDeps, run: RunEntity): boolean {
  return (run.status === 'running' || pipeline.claimed(run.key)) && run.currentStep === 'code-review';
}

export function runningVisit(
  { config, clock }: StepVisitDeps,
  run: RunEntity,
  name: string,
  previousAttempt: number,
  samples?: LiveSample[],
): Promise<VisitView> {
  return liveVisit(
    run.key,
    name,
    root(config),
    run.activeAttempt,
    previousAttempt,
    run.updatedAt,
    clock.now(),
    samples,
  );
}

/** The visits of a step: the stored ones, then the one running now when the step is the current one. */
export async function stepVisits(
  deps: StepVisitDeps,
  sources: Parameters<typeof storedVisits>[0],
): Promise<VisitView[]> {
  const { run, name, stats } = sources;
  const visits = await storedVisits(sources);
  if (run.status === 'running' && run.currentStep === name) {
    visits.push(await runningVisit(deps, run, name, stats.at(-1)?.attempt ?? 0, deps.live?.samplesOf(run.key, name)));
  }
  return visits;
}
