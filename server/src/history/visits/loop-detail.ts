/** The loop counter of the history lines the merge watch writes. They are not returns of a step. */
export const MERGE_WATCH_COUNTER = 'merge-watch';

/** The loop counter of the history lines a CI that does not start writes: the nudge of the host. They are not returns of a step. */
export const CI_WAIT_COUNTER = 'ci-wait';

/** The loop counter of the history lines the stall pass writes, one per automatic resume. They are not returns of a step. */
export const STALL_COUNTER = 'stall';

/**
 * The loop counter of the history line an automatic rebase writes when the host reports a merge conflict. The rebase
 * relaunches the run through no fault of its own work, so it is not a return of a step.
 */
export const REBASE_COUNTER = 'rebase';

/** The loop counters that are not returns of a step. */
export const NON_RETURN_COUNTERS: readonly string[] = [
  MERGE_WATCH_COUNTER,
  CI_WAIT_COUNTER,
  STALL_COUNTER,
  REBASE_COUNTER,
];

/** Whether a loop row is a return of a step. A relaunch after a rebase is no loop row, and the watches and the stall are no return. */
export function isReturn(loop: { counter: string }): boolean {
  return !NON_RETURN_COUNTERS.includes(loop.counter);
}

/** What `EventRepository.recordLoop` stores in `detail`. */
interface LoopDetail {
  /** The failed commands of a checks return that failed on their own; a command stopped by its services is not here. */
  commands?: string[];
  /** A checks return in which the services of some commands did not build or start. */
  services?: boolean;
  /** A pipeline return: its failed jobs, and whether the checks of the same content had passed. */
  jobs?: string[];
  ciOnly?: boolean;
  /** An automatic rebase row: the step whose visit started it, 'checks' or 'pipeline'. Rows written before it have none and read as 'pipeline'. */
  from?: string;
  /**
   * An automatic rebase row: the run's step read fresh after the move returned (checks or commit after a clean move,
   * implement after a conflict, the same step after a stay). Left out when the move ended in no step: Stop, a host
   * outage, the epic's parts running or a failed move.
   */
  to?: string;
}

/** The detail of a loop row; older rows and unreadable text give an empty one. */
export function readLoopDetail(detail: string | null | undefined): LoopDetail {
  try {
    return (JSON.parse(detail ?? '{}') as LoopDetail | null) ?? {};
  } catch {
    return {};
  }
}

/** The reviewers a review return names: `review_quality,review_security` reads `quality, security`. */
export function reviewersOf(reason: string): string[] {
  return reason
    .split(',')
    .map((id) => id.trim().replace(/^review_/, ''))
    .filter((name) => name !== '');
}
