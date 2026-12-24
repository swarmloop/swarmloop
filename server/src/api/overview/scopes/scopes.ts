import type { OverviewBlock, OverviewMilestonePick, OverviewScope, RunsView, RunSummary } from '../../../contract/api';
import type { BacklogRecord } from '../../../history/backlog/writers';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { countStatuses, type StatusCounts } from '../../../contract/steps/status-counts';
import { statusOf } from '../../../history/backlog/task-rows';
import { inMilestone } from '../../../history/stats/milestone-tasks';
import { sumBlocks } from '../milestones/block';
import type { BacklogFactsRead } from './backlog-facts';
import { mainOf, stateOf, type BacklogRepositoryName } from './scope-state';
import { workingNowOf } from './working-now';

/** What a scope is assembled from: the backlog facts, the run list, the milestones' blocks and the tasks' rows. */
interface ScopeInput {
  facts: BacklogFactsRead;
  view: RunsView;
  blocks: ReadonlyMap<number, OverviewBlock>;
  rows: StatsTaskRow[];
  now: number;
  sentBackOf: (runKey: string) => number;
}

/** One scope's own part of the input: its milestones, repositories, rows and runs. */
interface ScopeParts {
  backlog: string | null;
  backlogIds: number[];
  picks: OverviewMilestonePick[];
  repositories: BacklogRepositoryName[];
  rows: StatsTaskRow[];
  runs: RunSummary[];
}

/** The latest merge of a task of the backlogs, in a milestone or not; null before the first. */
function lastMergeOf(backlogIds: number[], { lastMerges }: BacklogFactsRead): string | null {
  const merged = lastMerges.filter(({ backlogId }) => backlogIds.includes(backlogId)).map(({ doneAt }) => doneAt);
  return merged.length === 0 ? null : merged.reduce((last, at) => (at > last ? at : last));
}

function scopeOf(parts: ScopeParts, input: ScopeInput, active: OverviewMilestonePick | undefined): OverviewScope {
  const { facts, now, sentBackOf } = input;
  const lastMergeAt = lastMergeOf(parts.backlogIds, facts);
  return {
    backlog: parts.backlog,
    activePercent: active?.block.tasks.percent ?? null,
    activeMilestone: active?.number ?? null,
    state: stateOf({ rows: parts.rows.filter(inMilestone), runs: parts.runs, readiness: facts.readiness }),
    lastMergeAt,
    sinceMergeMs: lastMergeAt === null ? null : Math.max(0, now - Date.parse(lastMergeAt)),
    main: mainOf(parts.repositories, facts.mainEvents),
    working: workingNowOf(parts.runs, sentBackOf),
    milestones: parts.backlog === null ? [] : parts.picks,
    all: sumBlocks(
      parts.picks.map(({ block }) => block),
      parts.repositories.length,
      now,
    ),
    items: itemsOf(parts.rows),
  };
}

/** The counts of the tasks with no milestone, as a milestone's tasks are counted; null with none. */
function itemsOf(rows: StatsTaskRow[]): StatusCounts | null {
  const loose = rows.filter((row) => !inMilestone(row));
  return loose.length === 0 ? null : countStatuses(loose.map(({ taskState }) => statusOf(taskState)));
}

/** The picks of every backlog: each milestone but the proposed, with its block. */
function picksOf({ facts, blocks }: ScopeInput): Map<number, OverviewMilestonePick[]> {
  const picks = new Map<number, OverviewMilestonePick[]>();
  for (const { backlogId, id, number, title, goal, status } of facts.milestones) {
    const block = blocks.get(id);
    if (status === 'proposed' || !block) continue;
    picks.set(backlogId, [...(picks.get(backlogId) ?? []), { number, title, goal, status, block }]);
  }
  return picks;
}

function repositoriesOf(backlog: BacklogRecord): BacklogRepositoryName[] {
  return backlog.repositories.map((name) => ({ backlogId: backlog.id as number, name }));
}

/**
 * One scope per backlog in id order, then All backlogs. A backlog's scope is its own runs, task rows, repositories and
 * milestones; All backlogs sums every one of them.
 */
export function scopesOf(input: ScopeInput): OverviewScope[] {
  const { facts, view, rows } = input;
  const picks = picksOf(input);
  const scopes = facts.backlogs.map((backlog) => {
    const own = picks.get(backlog.id as number) ?? [];
    const parts: ScopeParts = {
      backlog: backlog.name,
      backlogIds: [backlog.id as number],
      picks: own,
      repositories: repositoriesOf(backlog),
      rows: rows.filter(({ backlogId }) => backlogId === backlog.id),
      runs: view.runs.filter((run) => run.backlog?.name === backlog.name),
    };
    return scopeOf(
      parts,
      input,
      own.find(({ status }) => status === 'active'),
    );
  });
  const everyone: ScopeParts = {
    backlog: null,
    backlogIds: facts.backlogs.map(({ id }) => id as number),
    picks: [...picks.values()].flat(),
    repositories: facts.backlogs.flatMap(repositoriesOf),
    rows,
    runs: view.runs,
  };
  return [...scopes, scopeOf(everyone, input, undefined)];
}
