import type { RunSummary } from '../../contract/api';
import { DONE_SHOWN, type AcceptedMilestone, type DoneLatelyItem } from '../../contract/views/overview/done';
import { filterRuns, nested } from '../../contract/views/run-list';
import { epicMs, taskMs } from '../stats/units';

/** When a finished run ended: its merge or its close; else its start plus its wall clock. Later activity does not move it. */
function finishedAt(run: RunSummary): number {
  const merge = run.merge;
  if (merge && 'closed' in merge) {
    return Date.parse(merge.closed.at);
  }
  if (merge) {
    return Math.max(...Object.values(merge.merged).map((fact) => Date.parse(fact.at)));
  }
  return Date.parse(run.createdAt) + run.durationMs;
}

/** How many tasks a run holds: its subtasks, or itself when it has none. */
function tasksOf(run: RunSummary, children: Map<string, RunSummary[]>): number {
  return children.get(run.key)?.length || 1;
}

/** A done run's time by the one definition of the units module: an epic's from its start to its done time, a task's its working time. */
function timeOf(run: RunSummary): number {
  if (!run.epic) return taskMs(run.key, () => run.durationMs);
  const done = finishedAt(run);
  return epicMs({ createdAt: run.createdAt, doneAt: Number.isFinite(done) ? new Date(done).toISOString() : null }) ?? 0;
}

function runItem(run: RunSummary, children: Map<string, RunSummary[]>): DoneLatelyItem {
  const totals = run.epic ?? run;
  return {
    key: run.key,
    title: run.title,
    link: { run: run.key },
    run,
    runKeys: [run.key],
    finishedAt: finishedAt(run),
    durationMs: timeOf(run),
    usd: totals.usd,
    mergeRequest: null,
    tasks: tasksOf(run, children),
    fixes: 0,
    kind: children.get(run.key)?.length ? 'epic' : 'task',
    milestone: false,
  };
}

function milestoneItem(
  milestone: AcceptedMilestone,
  rows: Map<string, RunSummary>,
  children: Map<string, RunSummary[]>,
): DoneLatelyItem[] {
  const keys = new Set(milestone.runKeys);
  const runs = [...keys].flatMap((key) => rows.get(key) ?? []);
  if (runs.length === 0) {
    return [];
  }
  const ends = runs.map(finishedAt);
  const last = runs[ends.indexOf(Math.max(...ends))];
  const start = Math.min(...runs.map((run) => Date.parse(run.createdAt)));
  return [
    {
      key: `${milestone.backlog}/${milestone.number}`,
      title: milestone.title,
      link: { backlog: milestone.backlog },
      run: last,
      runKeys: runs.map((run) => run.key),
      finishedAt: Math.max(...ends),
      durationMs: Math.max(...ends) - start,
      usd: runs.reduce((sum, run) => sum + (run.epic ?? run).usd, 0),
      mergeRequest: null,
      tasks: runs.reduce((sum, run) => sum + tasksOf(run, children), 0),
      fixes: 0,
      kind: 'milestone',
      milestone: true,
    },
  ];
}

/**
 * The latest finished top-level items: runs, epics and accepted milestones, the newest finish first and in list order on a tie.
 * A run that a milestone holds shows in its milestone's line only.
 */
export function doneItems(runs: RunSummary[], milestones: AcceptedMilestone[]): DoneLatelyItem[] {
  const done = filterRuns(runs, '', 'done').visible;
  const rows = new Map(done.map((run) => [run.key, run]));
  const { children } = nested(runs);
  const own = nested(done).tops.filter((run) => !run.backlog || run.backlog.milestone === null);
  return [
    ...own.map((run) => runItem(run, children)),
    ...milestones.flatMap((milestone) => milestoneItem(milestone, rows, children)),
  ]
    .sort((left, right) => right.finishedAt - left.finishedAt)
    .slice(0, DONE_SHOWN);
}
