import type { OverviewMain, OverviewState, RunSummary } from '../../../contract/api';
import { needsPerson } from '../../../contract/states/state-words';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { LatestMainEvent } from '../../../history/backlog/backlog.repository';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { statusOf } from '../../../history/backlog/task-rows';

/**
 * The state chip of a scope: blocked by a failing readiness item (its short words), else by a blocked task (its note,
 * else its title), else the count of runs that wait for a person, else moving.
 */
export function stateOf({
  rows,
  runs,
  readiness,
}: {
  rows: StatsTaskRow[];
  runs: RunSummary[];
  readiness: ReadinessItem[];
}): OverviewState {
  const failing = readiness.find(({ status }) => status === 'fail');
  if (failing) return { kind: 'blocked', why: failing.short };
  const blocked = rows.find((row) => statusOf(row.taskState) === 'blocked');
  if (blocked) {
    const title = runs.find(({ key }) => key === blocked.key)?.title ?? blocked.taskId;
    return { kind: 'blocked', why: blocked.taskNote || `${title} is blocked` };
  }
  const count = runs.filter(({ state, stateReason }) => needsPerson(state, stateReason)).length;
  return count > 0 ? { kind: 'waits', count } : { kind: 'moving' };
}

/** A repository of a backlog; the same name in two backlogs is two repositories. */
export interface BacklogRepositoryName {
  backlogId: number;
  name: string;
}

/** The latest main event of each repository: red ones by name, green ones and those never checked by count. */
export function mainOf(repositories: BacklogRepositoryName[], events: LatestMainEvent[]): OverviewMain {
  const kinds = new Map(events.map(({ backlogId, repository, kind }) => [`${backlogId}/${repository}`, kind]));
  const kindOf = ({ backlogId, name }: BacklogRepositoryName) => kinds.get(`${backlogId}/${name}`);
  const red = repositories.filter((one) => kindOf(one) === 'main-red').map(({ name }) => name);
  const green = repositories.filter((one) => kindOf(one) === 'main-green').length;
  return { repositories: repositories.length, red, green, unchecked: repositories.length - red.length - green };
}
