import type { RunEntity, StepStatEntity } from '../../history/entities';
import { storedState } from '../../history/run-state';

/** The attempt a run has when it has had no visit. */
const NO_ATTEMPT = 'none';

/** The outages that a resume key names: a model host, a CI that did not start, docker and the disk. */
type OutagePrefix = 'host' | 'ci' | 'docker' | 'disk';

/** The attempt of each run's last visit, by run id: the attempt a wait or a block cut. A run with no visit has `none`. */
export function lastAttemptOf(stats: ReadonlyMap<number, readonly StepStatEntity[]>): Map<number, string> {
  return new Map([...stats].map(([runId, visits]) => [runId, visits[visits.length - 1]?.attemptId ?? NO_ATTEMPT]));
}

/** Names an outage by the attempt it cut and by its own retry time (or message), so another write to the run does not move it. */
export function outageKey(prefix: OutagePrefix, run: RunEntity, attempts: ReadonlyMap<number, string>): string {
  const reason = storedState(run).reason;
  return `${prefix}-${attempts.get(run.id) ?? NO_ATTEMPT}-${(prefix === 'disk' ? reason?.message : reason?.retryAt) ?? ''}`;
}

/** Names a spend stop by the attempt it cut and the limit, so a limit raised again resumes the run once more. */
export function spendKey(run: RunEntity, attempts: ReadonlyMap<number, string>, limitUsd: number): string {
  return `spend-${attempts.get(run.id) ?? NO_ATTEMPT}-${limitUsd}`;
}
