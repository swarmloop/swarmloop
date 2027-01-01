import type { OverviewTime } from '../../../contract/api';
import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import type { RunEta } from '../../../contract/views/eta';
import { statusOf } from '../../../history/backlog/task-rows';
import type { SettledTasks } from '../../../history/kept-figures/units/unit-reads';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';

const NOT_STARTED: OverviewTime = {
  startedAt: null,
  endAt: null,
  finished: false,
  elapsedMs: null,
  leftMs: null,
  percentOfTime: null,
  noEstimate: null,
};

function finishedTime(startedAt: string, endAt: string | null): OverviewTime {
  const elapsedMs = endAt === null ? null : Math.max(0, Date.parse(endAt) - Date.parse(startedAt));
  return { startedAt, endAt, finished: true, elapsedMs, leftMs: null, percentOfTime: 100, noEstimate: null };
}

/**
 * A time still running: from its start to `endAt`, the expected end, with `leftMs` still to go; no end without an
 * estimate, with its reason.
 */
function runningTime(
  startedAt: string,
  now: number,
  end: { endAt: string; leftMs: number } | { endAt: null; noEstimate: string | null },
): OverviewTime {
  const elapsedMs = Math.max(0, now - Date.parse(startedAt));
  if (end.endAt === null) return { ...NOT_STARTED, startedAt, elapsedMs, noEstimate: end.noEstimate };
  const { endAt, leftMs } = end;
  const total = elapsedMs + leftMs;
  const percentOfTime = total === 0 ? 100 : Math.round((elapsedMs / total) * 100);
  return { startedAt, endAt, finished: false, elapsedMs, leftMs, percentOfTime, noEstimate: null };
}

/** Why an open milestone has no estimate: its longest chain takes longer than usual, a task waits for a person, or there is nothing left to run. */
function noEstimateWhy(rows: StatsTaskRow[], eta: RunEta | null): string {
  if (eta && eta.leftMs === null && eta.why === 'longer') return 'takes longer than usual';
  const waits = rows.some(({ taskState }) => {
    const status = statusOf(taskState);
    return !['merged', 'skipped', 'running', 'green'].includes(status);
  });
  return waits ? 'no estimate while a task waits for you' : 'nothing left to estimate';
}

/**
 * The time of one milestone from its task rows and the groups of its settled tasks that are not read as rows: not started
 * before a task run that is not planned exists; finished with its final figures once accepted; else running to the
 * expected end, `eta` being the one milestone estimate. In a paused backlog the time left is the estimate's own span, so it
 * stands still while the expected end moves on.
 */
export function timeOf({
  rows,
  settled,
  status,
  now,
  eta,
  paused,
}: {
  rows: StatsTaskRow[];
  settled: readonly SettledTasks[];
  status: MilestoneStatus;
  now: number;
  eta: RunEta | null;
  paused: boolean;
}): OverviewTime {
  const started = [
    ...rows.filter(({ planned }) => planned === 0).map(({ createdAt }) => createdAt),
    ...settled.flatMap(({ startedAt }) => (startedAt === null ? [] : [startedAt])),
  ];
  if (started.length === 0) return NOT_STARTED;
  const startedAt = started.reduce((first, at) => (at < first ? at : first));
  if (status === 'accepted') {
    const ends = [
      ...rows
        .filter(({ taskState }) => statusOf(taskState) === 'merged')
        .flatMap(({ doneAt }) => (doneAt === null ? [] : [doneAt])),
      ...settled.flatMap(({ mergedAt }) => (mergedAt === null ? [] : [mergedAt])),
    ];
    return finishedTime(startedAt, ends.length === 0 ? null : ends.reduce((last, at) => (at > last ? at : last)));
  }
  if (!eta || eta.doneAt === null)
    return runningTime(startedAt, now, { endAt: null, noEstimate: noEstimateWhy(rows, eta) });
  const leftMs = paused ? eta.leftMs : Math.max(0, Date.parse(eta.doneAt) - now);
  return runningTime(startedAt, now, { endAt: eta.doneAt, leftMs });
}

/**
 * The time of several milestones: from the earliest start to the latest end, finished only when all are. Its time left is
 * the largest of theirs, which is the latest end minus now, and stands still when they do.
 */
export function sumTimes(times: OverviewTime[], now: number): OverviewTime {
  const startedAts = times.flatMap(({ startedAt }) => (startedAt === null ? [] : [startedAt]));
  if (startedAts.length === 0) return NOT_STARTED;
  const startedAt = startedAts.reduce((first, at) => (at < first ? at : first));
  const ends = times.flatMap(({ endAt }) => (endAt === null ? [] : [endAt]));
  const latest = ends.length === 0 ? null : ends.reduce((last, at) => (at > last ? at : last));
  if (times.every(({ finished }) => finished)) return finishedTime(startedAt, latest);
  const open = times.filter(({ startedAt: at, endAt, finished }) => at !== null && !finished && endAt === null);
  if (open.length > 0) return runningTime(startedAt, now, { endAt: null, noEstimate: open[0].noEstimate });
  if (latest === null) return runningTime(startedAt, now, { endAt: null, noEstimate: null });
  const leftMs = Math.max(0, ...times.flatMap((time) => (time.leftMs === null ? [] : [time.leftMs])));
  return runningTime(startedAt, now, { endAt: latest, leftMs });
}
