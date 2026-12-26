import type {
  OverviewBlock,
  OverviewMilestonePick,
  OverviewScope,
  OverviewState,
  OverviewWorking,
  RunsView,
  RunSummary,
} from '../../../contract/api';
import { needsPerson } from '../../../contract/states/state-words';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { BacklogRecord } from '../../../history/backlog/writers';
import type { SettledTasks } from '../../../history/kept-figures/units/unit-reads';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import type { StatusCounts } from '../../../contract/steps/status-counts';
import { countsWithSettled } from '../milestones/settled-counts';
import { statusOf } from '../../../history/backlog/task-rows';
import { inMilestone } from '../../../history/stats/milestone-tasks';
import { sumBlocks } from '../milestones/block';
import type { BacklogFactsRead } from './backlog-facts';
import { mainOf, stateOf, type BacklogRepositoryName } from './scope-state';
import { workingNowOf } from './working-now';

/** What All backlogs adds to the backlog scopes: the runs that belong to none, the readiness report and the time. */
interface AllBacklogsInput {
  runs: RunSummary[];
  readiness: ReadinessItem[];
  now: number;
  sentBackOf: (runKey: string) => number;
}

/** What a scope is assembled from: the backlog facts, the run list, the milestones' blocks and the tasks' rows. */
interface ScopeInput {
  facts: BacklogFactsRead;
  view: RunsView;
  blocks: ReadonlyMap<number, OverviewBlock>;
  rows: StatsTaskRow[];
  settled: readonly SettledTasks[];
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
  /** The settled tasks of the scope's backlogs outside an active milestone, which the database counted. */
  settled: readonly SettledTasks[];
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
    items: itemsOf(parts.rows, parts.settled),
  };
}

/** The counts of the tasks with no milestone, as a milestone's tasks are counted; null with none. */
function itemsOf(rows: StatsTaskRow[], settled: readonly SettledTasks[]): StatusCounts | null {
  const loose = rows.filter((row) => !inMilestone(row));
  const looseSettled = settled.filter(({ milestoneId }) => milestoneId === null);
  return loose.length + looseSettled.length === 0
    ? null
    : countsWithSettled(
        loose.map(({ taskState }) => statusOf(taskState)),
        looseSettled,
      );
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

const newest = (a: OverviewWorking, b: OverviewWorking): number =>
  a.startedAt === b.startedAt ? a.key.localeCompare(b.key) : a.startedAt < b.startedAt ? 1 : -1;

/** The state of All backlogs: a failing readiness item, else the first blocked backlog, else the runs that wait for a person. */
function allStateOf(scopes: OverviewScope[], { runs, readiness }: AllBacklogsInput): OverviewState {
  const failing = readiness.find(({ status }) => status === 'fail');
  if (failing) return { kind: 'blocked', why: failing.short };
  const blocked = scopes.find(({ state }) => state.kind === 'blocked');
  if (blocked) return blocked.state;
  const waiting = scopes.reduce((sum, { state }) => sum + (state.kind === 'waits' ? state.count : 0), 0);
  const count = waiting + runs.filter(({ state, stateReason }) => needsPerson(state, stateReason)).length;
  return count > 0 ? { kind: 'waits', count } : { kind: 'moving' };
}

/**
 * The All backlogs scope: the backlog scopes summed. Its latest merge is the latest of theirs, its repositories, running
 * work and task counts the sum of theirs, its blocks the sum of their milestones' blocks. `runs` are the runs of no
 * backlog scope: they too are working now and wait for a person.
 */
export function allBacklogsOf(scopes: OverviewScope[], input: AllBacklogsInput): OverviewScope {
  const { now, sentBackOf } = input;
  const merges = scopes.flatMap(({ lastMergeAt }) => (lastMergeAt === null ? [] : [lastMergeAt]));
  const lastMergeAt = merges.length === 0 ? null : merges.reduce((last, at) => (at > last ? at : last));
  const repositories = scopes.reduce((sum, { main }) => sum + main.repositories, 0);
  const working = [...scopes.flatMap((scope) => scope.working.runs), ...workingNowOf(input.runs, sentBackOf).runs];
  const items = scopes.flatMap((scope) => (scope.items === null ? [] : [scope.items]));
  return {
    backlog: null,
    activePercent: null,
    activeMilestone: null,
    state: allStateOf(scopes, input),
    lastMergeAt,
    sinceMergeMs: lastMergeAt === null ? null : Math.max(0, now - Date.parse(lastMergeAt)),
    main: {
      repositories,
      red: scopes.flatMap(({ main }) => main.red),
      green: scopes.reduce((sum, { main }) => sum + main.green, 0),
      unchecked: scopes.reduce((sum, { main }) => sum + main.unchecked, 0),
    },
    working: { runs: working.sort(newest), count: working.length },
    milestones: [],
    all: sumBlocks(
      scopes.flatMap(({ milestones }) => milestones.map(({ block }) => block)),
      repositories,
      now,
    ),
    items:
      items.length === 0
        ? null
        : {
            merged: items.reduce((sum, one) => sum + one.merged, 0),
            running: items.reduce((sum, one) => sum + one.running, 0),
            waiting: items.reduce((sum, one) => sum + one.waiting, 0),
            total: items.reduce((sum, one) => sum + one.total, 0),
          },
  };
}

/**
 * One scope per backlog in id order, then All backlogs. A backlog's scope is its own runs, task rows, repositories and
 * milestones; All backlogs is `allBacklogsOf` them.
 */
export function scopesOf(input: ScopeInput): OverviewScope[] {
  const { facts, view, rows, settled, now, sentBackOf } = input;
  const picks = picksOf(input);
  const scopes = facts.backlogs.map((backlog) => {
    const own = picks.get(backlog.id as number) ?? [];
    const parts: ScopeParts = {
      backlog: backlog.name,
      backlogIds: [backlog.id as number],
      picks: own,
      repositories: repositoriesOf(backlog),
      rows: rows.filter(({ backlogId }) => backlogId === backlog.id),
      settled: settled.filter(({ backlogId }) => backlogId === backlog.id),
      runs: view.runs.filter((run) => run.backlog?.name === backlog.name),
    };
    return scopeOf(
      parts,
      input,
      own.find(({ status }) => status === 'active'),
    );
  });
  const loose = view.runs.filter((run) => !scopes.some(({ backlog }) => backlog === run.backlog?.name));
  return [...scopes, allBacklogsOf(scopes, { runs: loose, readiness: facts.readiness, now, sentBackOf })];
}
