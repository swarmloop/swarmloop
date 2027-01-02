import type { Clock } from '../../core/clock';
import type { VisitView } from '../../contract/api';
import type { LiveSample } from '../../contract/views/live';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';
import { ranOn } from '../../history/agent-calls/agent-call';
import type { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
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
  /** The attempt's call rows, which say the model a running launch runs on. */
  calls: Pick<AgentCallRepository, 'rowsOfAttempt'>;
  live?: Pick<LiveHub, 'samplesOf'>;
}

/** True while the code-review step runs, so its reviewers write the run's active attempt. */
export function reviewRunning({ pipeline }: StepVisitDeps, run: RunEntity): boolean {
  return (run.status === 'running' || pipeline.claimed(run.key)) && run.currentStep === 'code-review';
}

/** The live visit of a step. `ran` is the model of the newest call when the caller already read the rows, null for none. */
export async function runningVisit(
  deps: StepVisitDeps,
  run: RunEntity,
  name: string,
  previousAttempt: number,
  samples?: LiveSample[],
  last?: Pick<StepStatEntity, 'finishedAt'> | null,
  ran?: { model: string } | null,
): Promise<VisitView> {
  const { events, clock, visits } = deps;
  // The caller that has read the run's visits hands over the last one; else it is read here.
  const previous = last === undefined ? await visits.lastStat(run.id) : last;
  const launched = ran === undefined ? await ranOfAttempt(deps.calls, run, name) : ran;
  const visit = await liveVisit(
    events,
    run.id,
    logEventOfAnyRuntime,
    name,
    run.activeAttempt,
    previousAttempt,
    run.updatedAt,
    clock.now(),
    samples,
    previous?.finishedAt ?? null,
  );
  // The visit names the model its own launch runs on; until a call row exists the step page names the current choice.
  return launched ? { ...visit, model: launched.model } : visit;
}

async function ranOfAttempt(calls: StepVisitDeps['calls'], run: RunEntity, name: string) {
  return run.activeAttempt ? ranOn(await calls.rowsOfAttempt(run.activeAttempt), name) : null;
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
