import type { OverviewBlock, OverviewScope, RunsView } from '../../../contract/api';
import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import type { RunEta } from '../../../contract/views/eta';
import { milestoneCost, type MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { statusOf } from '../../../history/backlog/task-rows';
import { inMilestone, type StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { blockOf } from '../milestones/block';
import type { MilestoneSums } from '../milestones/milestone-sums';
import { timeOf } from '../milestones/milestone-time';
import type { BacklogFactsRead } from '../scopes/backlog-facts';
import { scopesOf } from '../scopes/scopes';

/** What the blocks and the scopes are read from: the task rows and the milestones' kept sums. */
export interface BlockParts {
  tasks: StatsTaskRow[];
  milestones: MilestoneSums;
}

/**
 * What the blocks are read for: the milestones, the one milestone estimate of an active milestone (`etaOf`), a
 * milestone's kept cost (`costOf`) and the repository count of a backlog by its name (`repositoriesOf`).
 */
export interface BlockReads {
  milestones: readonly { id: number; status: MilestoneStatus; backlogName: string }[];
  etaOf: (milestoneId: number) => RunEta | null;
  costOf: (milestoneId: number) => MilestoneCost;
  repositoriesOf: (backlog: string) => number;
}

/** The block of each of `reads.milestones` by id, for `now`: a milestone with no task rows gets a zero one. */
export function blocksByMilestone(parts: BlockParts, now: number, reads: BlockReads): Map<number, OverviewBlock> {
  const rowsOf = new Map<number, StatsTaskRow[]>();
  for (const row of parts.tasks.filter(inMilestone))
    rowsOf.set(row.milestoneId, [...(rowsOf.get(row.milestoneId) ?? []), row]);
  return new Map(
    reads.milestones.map(({ id, status, backlogName }) => {
      const rows = rowsOf.get(id) ?? [];
      const time = timeOf({ rows, status, now, eta: status === 'active' ? reads.etaOf(id) : null });
      return [
        id,
        blockOf({
          statuses: rows.map(({ taskState }) => statusOf(taskState)),
          sum: parts.milestones.of(id),
          time,
          cost: reads.costOf(id),
          repositories: reads.repositoriesOf(backlogName),
        }),
      ];
    }),
  );
}

/** The scopes of the answer: the milestones' blocks from the kept sums, the one estimate from the facts. */
export function answerScopes(
  parts: BlockParts,
  reads: {
    view: RunsView;
    facts: BacklogFactsRead;
    now: number;
    costs: ReadonlyMap<number, MilestoneCost>;
    sentBackOf: (runKey: string) => number;
  },
): OverviewScope[] {
  const { view, facts, now, costs, sentBackOf } = reads;
  const repositories = new Map(facts.backlogs.map(({ name, repositories: list }) => [name, list.length]));
  const blocks = blocksByMilestone(parts, now, {
    milestones: facts.milestones,
    etaOf: (id) => facts.etas.get(id) ?? null,
    costOf: (id) => costs.get(id) ?? milestoneCost(undefined),
    repositoriesOf: (name) => repositories.get(name) ?? 0,
  });
  return scopesOf({ facts, view, blocks, rows: parts.tasks, now, sentBackOf });
}
