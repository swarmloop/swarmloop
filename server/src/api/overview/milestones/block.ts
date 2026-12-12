import type { OverviewBlock, OverviewMoneyTiles, OverviewTaskCounts, OverviewTime } from '../../../contract/api';
import type { SubtaskStatus } from '../../../contract/steps/subtask';
import { milestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { round } from '../../stats/groups';
import { MICRO } from '../figures/family-figures';
import type { MilestoneSum, UnitTotals } from './milestone-sums';
import { sumTimes } from './milestone-time';

const percentOf = (merged: number, total: number): number => (total === 0 ? 0 : Math.round((merged / total) * 100));

function countsOf(statuses: SubtaskStatus[], sum: MilestoneSum, repositories: number): OverviewTaskCounts {
  const counted = statuses.filter((status) => status !== 'skipped');
  const merged = counted.filter((status) => status === 'merged').length;
  const running = counted.filter((status) => status === 'running' || status === 'green').length;
  return {
    merged,
    running,
    waiting: counted.length - merged - running,
    total: counted.length,
    percent: percentOf(merged, counted.length),
    epics: sum.shape.epics,
    subtasks: sum.shape.subtasks,
    repositories,
  };
}

/** The mean time of the units that have one, in whole milliseconds; null with none. */
const meanMs = ({ ms, timed }: UnitTotals): number | null => (timed === 0 ? null : Math.round(ms / timed));

function tilesOf(
  milestoneId: number,
  sum: MilestoneSum,
  ms: number | null,
  turnUsd: ReadonlyMap<number, number>,
): OverviewMoneyTiles {
  const { epics, subtasks } = sum;
  const cost = milestoneCost(milestoneId, [{ milestoneId, usd: sum.usd / MICRO }], turnUsd);
  return {
    total: { usd: cost.usd, tasksUsd: cost.tasksUsd, plannerUsd: cost.plannerUsd, ms },
    epic:
      epics.count === 0
        ? null
        : {
            usd: round(epics.usd / epics.count / MICRO),
            ms: meanMs(epics),
            finished: epics.count,
            subtasks: Math.round(epics.subtasks / epics.count),
          },
    subtask:
      subtasks.count === 0
        ? null
        : { usd: round(subtasks.usd / subtasks.count / MICRO), ms: meanMs(subtasks), finished: subtasks.count },
  };
}

/** The block of one milestone: its tasks' statuses, its kept sums, its time and the planner turns' spend by milestone id. */
export function blockOf({
  milestoneId,
  statuses,
  sum,
  time,
  turnUsd,
  repositories,
}: {
  milestoneId: number;
  statuses: SubtaskStatus[];
  sum: MilestoneSum;
  time: OverviewTime;
  turnUsd: ReadonlyMap<number, number>;
  repositories: number;
}): OverviewBlock {
  const { review, checks, pipeline } = sum.kinds;
  return {
    tasks: countsOf(statuses, sum, repositories),
    time,
    money: tilesOf(milestoneId, sum, time.elapsedMs, turnUsd),
    sentBack: { review, checks, pipeline, total: review + checks + pipeline },
  };
}

interface Tile {
  usd: number;
  ms: number | null;
  finished: number;
}

/** The mean of the tiles of several blocks, each weighted by how many units it finished; null with none. */
function weighted(tiles: (Tile | null)[]): Tile | null {
  const present = tiles.flatMap((tile) => (tile === null ? [] : [tile]));
  const finished = present.reduce((sum, tile) => sum + tile.finished, 0);
  if (finished === 0) return null;
  const timed = present.filter((tile) => tile.ms !== null);
  const timedCount = timed.reduce((sum, tile) => sum + tile.finished, 0);
  const timedSum = timed.reduce((sum, tile) => sum + (tile.ms ?? 0) * tile.finished, 0);
  return {
    usd: round(present.reduce((sum, tile) => sum + tile.usd * tile.finished, 0) / finished),
    ms: timedCount === 0 ? null : Math.round(timedSum / timedCount),
    finished,
  };
}

/** Several blocks as one, over the union of their units; `repositories` is the count of the scope they are summed for. */
export function sumBlocks(blocks: OverviewBlock[], repositories: number, now: number): OverviewBlock {
  const add = (pick: (block: OverviewBlock) => number): number => blocks.reduce((sum, block) => sum + pick(block), 0);
  const merged = add((block) => block.tasks.merged);
  const total = add((block) => block.tasks.total);
  const time = sumTimes(
    blocks.map((block) => block.time),
    now,
  );
  const epic = weighted(blocks.map((block) => block.money.epic));
  const subtask = weighted(blocks.map((block) => block.money.subtask));
  const epics = blocks.flatMap((block) => (block.money.epic ? [block.money.epic] : []));
  const review = add((block) => block.sentBack.review);
  const checks = add((block) => block.sentBack.checks);
  const pipeline = add((block) => block.sentBack.pipeline);
  return {
    tasks: {
      merged,
      running: add((block) => block.tasks.running),
      waiting: add((block) => block.tasks.waiting),
      total,
      percent: percentOf(merged, total),
      epics: add((block) => block.tasks.epics),
      subtasks: add((block) => block.tasks.subtasks),
      repositories,
    },
    time,
    money: {
      total: {
        usd: add((block) => block.money.total.usd),
        tasksUsd: add((block) => block.money.total.tasksUsd),
        plannerUsd: add((block) => block.money.total.plannerUsd),
        ms: time.elapsedMs,
      },
      epic: epic && {
        usd: epic.usd,
        ms: epic.ms,
        finished: epic.finished,
        subtasks: Math.round(epics.reduce((sum, tile) => sum + tile.subtasks * tile.finished, 0) / epic.finished),
      },
      subtask: subtask && { usd: subtask.usd, ms: subtask.ms, finished: subtask.finished },
    },
    sentBack: { review, checks, pipeline, total: review + checks + pipeline },
  };
}
