import type { OverviewBlock, OverviewScope, OverviewView, RunsView } from '../../../contract/api';
import type { QuarterRow } from '../../../history/kept-figures/figure-reads';
import type { MilestoneRunFigures, SettledTasks } from '../../../history/kept-figures/units/unit-reads';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { keptBucketsOf } from '../../stats/counting';
import { kindsOfQuarters, MilestoneSums, type ReturnKinds } from '../milestones/milestone-sums';
import type { BacklogFactsRead } from '../scopes/backlog-facts';
import { allTimeWindow, type FirstTimes } from './period';
import { answerScopes, blocksByMilestone, type BlockParts, type BlockReads } from './scope-blocks';

/**
 * What one reading gives: the times that bound the days, the quarter rows by day, the milestones' runs figures, the returns
 * of the runs that are working now by key and the tasks' rows. A reading of the backlogs' figures has no quarter rows and
 * gives the milestones' returns by kind from their totals.
 */
export interface FiguresReading {
  first: FirstTimes;
  quarters: QuarterRow[];
  figures: { milestones: MilestoneRunFigures[] };
  sentBack: ReadonlyMap<string, number>;
  tasks: StatsTaskRow[];
  settled: SettledTasks[];
  milestoneKinds?: ReadonlyMap<number, ReturnKinds>;
}

/**
 * The Overview's figures, worked out from one reading of kept numbers: the quarter rows of all time and the runs' own
 * figures. Nothing is counted from step, loop, turn, event or document rows, and nothing is kept between answers.
 */
export class OverviewFigures {
  private readonly windowRows: QuarterRow[];
  private readonly milestones: MilestoneSums;

  private constructor(
    private readonly reading: FiguresReading,
    now: number,
    tzOffset: number,
  ) {
    const keys = new Set(
      keptBucketsOf(reading.quarters, allTimeWindow(reading.first, now, tzOffset)).map(({ key }) => key),
    );
    this.windowRows = reading.quarters.filter(({ key }) => keys.has(key));
    this.milestones = MilestoneSums.from({
      kinds: reading.milestoneKinds ?? kindsOfQuarters(this.windowRows),
      milestones: reading.figures.milestones,
    });
  }

  /** The figures of a viewer at `tzOffset`, worked out from `reading` as of `now`. */
  static of(reading: FiguresReading, tzOffset: number, now: number): OverviewFigures {
    return new OverviewFigures(reading, now, tzOffset);
  }

  /** The block of each of `reads.milestones` by id, for `now`: a milestone with no task rows gets a zero one. */
  blocksByMilestone(now: number, reads: BlockReads): Map<number, OverviewBlock> {
    return blocksByMilestone(this.blockParts(), now, reads);
  }

  /** The returns kept for a run and its subtasks: its sent-back count; 0 for a run the reading does not list. */
  sentBackOf(runKey: string): number {
    return this.reading.sentBack.get(runKey) ?? 0;
  }

  /** The scopes of the answer: the milestones' blocks from the sums, the one estimate from the facts, the costs as the facts hold them. */
  scopesOf(view: RunsView, facts: BacklogFactsRead, now: number, costs: BacklogFactsRead['costs']): OverviewScope[] {
    return answerScopes(this.blockParts(), { view, facts, now, costs, sentBackOf: (key) => this.sentBackOf(key) });
  }

  /** The Overview's answer for `now`: the scopes of every backlog, with the costs the facts hold. */
  answer(view: RunsView, facts: BacklogFactsRead, now: number): OverviewView {
    return { scopes: this.scopesOf(view, facts, now, facts.costs) };
  }

  private blockParts(): BlockParts {
    return { tasks: this.reading.tasks, settled: this.reading.settled, milestones: this.milestones };
  }
}
