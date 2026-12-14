import { NotFoundException } from '@nestjs/common';
import type { RawLogPage } from '../../contract/readable-log/raw-page';
import { pipelineStepOf } from '../../contract/steps/steps';
import { knownAttempts } from '../../core/output/attempt-output';
import type { RunEntity, StepStatEntity } from '../../history/entities';
import type { StepEventLog } from '../../history/documents/step-event.log';
import type { RunRepository } from '../../history/runs/run.repository';
import type { VisitRepository } from '../../history/visits/visit.repository';
import { rawPaging, requireRun } from './run';

/** What the transcript read needs: the run and its stats, which name the attempts, and the one reader of stored output. */
interface RawLogDeps {
  runs: RunRepository;
  visits: VisitRepository;
  events: StepEventLog;
}

/** The newest attempt of a step: the active one while the step is current, else the last stored visit that has one. */
function newestAttempt(run: RunEntity, stats: StepStatEntity[], step: string): string | null {
  const owner = pipelineStepOf(step);
  if (run.activeAttempt && (run.currentStep === step || run.currentStep === owner)) {
    return run.activeAttempt;
  }
  const own = stats.filter((stat) => stat.attemptId && (stat.step === step || stat.step === owner));
  return own.at(-1)?.attemptId ?? null;
}

/**
 * One page of the raw log of an attempt, from its stored events: the newest page, the page before `before`, or what
 * came after `after` (the page a running step grew by). The attempt is one the run's stats or its active attempt name,
 * never one found in `data/`; a step with no attempt yet has an empty page.
 */
export async function readRawLog(
  deps: RawLogDeps,
  key: string,
  step: string,
  attempt: string | null,
  query: { before?: string; after?: string; limit?: string },
): Promise<RawLogPage> {
  const { before, after, limit } = rawPaging(query);
  const run = await requireRun(deps.runs, key);
  const stats = await deps.visits.listStats(run.id);
  if (attempt && !knownAttempts(run.activeAttempt, stats).includes(attempt)) {
    throw new NotFoundException(`${attempt} is not an attempt of ${step}`);
  }
  const attemptId = attempt || newestAttempt(run, stats, step);
  if (attemptId === null) {
    return { events: [], before: null };
  }
  if (after !== undefined) {
    return { events: await deps.events.rawAfter(run.id, step, attemptId, after, limit), before: null };
  }
  return deps.events.rawPage(run.id, step, attemptId, before, limit);
}
