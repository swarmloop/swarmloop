import type { OverviewBlock, OverviewMilestonePick, OverviewScope, RunsView, RunSummary } from '../../../contract/api';
import type { BacklogRecord } from '../../../history/backlog/writers';
import { statusOf } from '../../../history/backlog/task-rows';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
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
  picks: OverviewMilestonePick[];
  repositories: BacklogRepositoryName[];
  rows: StatsTaskRow[];
  runs: RunSummary[];
}

/** The latest merge of a task of the scope; null before the first. */
function lastMergeOf(rows: StatsTaskRow[]): string | null {
  const merged = rows.flatMap((row) =>
    row.doneAt !== null && statusOf(row.taskState) === 'merged' ? [row.doneAt] : [],
  );
  return merged.length === 0 ? null : merged.reduce((last, at) => (at > last ? at : last));
}

function scopeOf(parts: ScopeParts, input: ScopeInput, active: OverviewMilestonePick | undefined): OverviewScope {
  const { facts, now, sentBackOf } = input;
  const lastMergeAt = lastMergeOf(parts.rows);
  return {
    backlog: parts.backlog,
    activePercent: active?.block.tasks.percent ?? null,
    activeMilestone: active?.number ?? null,
    state: stateOf({ rows: parts.rows, runs: parts.runs, readiness: facts.readiness }),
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
  };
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
    picks: [...picks.values()].flat(),
    repositories: facts.backlogs.flatMap(repositoriesOf),
    rows,
    runs: view.runs,
  };
  return [...scopes, scopeOf(everyone, input, undefined)];
}
