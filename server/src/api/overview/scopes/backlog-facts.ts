import { Injectable } from '@nestjs/common';
import type { RunEta } from '../../../contract/views/eta';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { LastMerge, LatestMainEvent, MilestoneOfBacklog } from '../../../history/backlog/record-reads';
import { costsInRange, type CostRange } from '../figures/range-costs';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogRecord } from '../../../history/backlog/writers';
import type { StatsTaskRow } from '../../../history/stats/milestone-tasks';
import { milestoneCosts, type MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { TaskFigures } from '../../../pipeline/backlog/task-figures';
import { ReadinessService } from '../../../readiness/readiness.service';

/** What the Overview's scopes read of the backlogs, once per answer. */
export interface BacklogFactsRead {
  backlogs: BacklogRecord[];
  milestones: MilestoneOfBacklog[];
  mainEvents: LatestMainEvent[];
  /** When each backlog's latest task merged, whether or not it is in a milestone. */
  lastMerges: LastMerge[];
  readiness: ReadinessItem[];
  /** The one milestone estimate of each active milestone, by milestone id; null when no task is open. */
  etas: ReadonlyMap<number, RunEta | null>;
  /** The kept cost of every milestone, the proposed ones included, by milestone id. */
  costs: ReadonlyMap<number, MilestoneCost>;
  /** The runs that hold a task of a backlog, in a milestone or not: the task counts, times and Where we are read them. */
  tasks: StatsTaskRow[];
}

/**
 * Reads the backlogs, their milestones, the latest main events, the latest merges, the readiness report and the task
 * rows: each one statement, never a backlog's view. The last read is kept: `current` gives it, `reread` reads again. The
 * milestones' costs are kept figures that move with every paid call and the task rows with every run, so `current` reads
 * them again on each call. `readOf` reads some backlogs only, and keeps nothing.
 */
@Injectable()
export class BacklogFacts {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly reads: BacklogSummaryReads,
    private readonly figures: TaskFigures,
    private readonly readiness: ReadinessService,
    private readonly figureReads: FigureReads,
  ) {}

  private kept: BacklogFactsRead | undefined;

  /** The kept read with the costs read now; a whole read when none is kept. */
  async current(): Promise<BacklogFactsRead> {
    const kept = this.kept;
    if (kept === undefined) return this.reread();
    const [costs, tasks] = await Promise.all([this.costsOf(kept.milestones), this.reads.taskRows()]);
    return { ...kept, costs, tasks };
  }

  /** Reads again, keeps that read and gives it. A read that fails keeps the earlier one, if any, and throws. */
  async reread(): Promise<BacklogFactsRead> {
    this.kept = await this.readAll();
    return this.kept;
  }

  /** A read like `reread` of the backlogs with these ids only, their milestones, task rows and costs; it is not kept. */
  readOf(backlogIds: readonly number[]): Promise<BacklogFactsRead> {
    return this.readAll(backlogIds);
  }

  private async readAll(backlogIds?: readonly number[]): Promise<BacklogFactsRead> {
    const [allBacklogs, allMilestones, mainEvents, lastMerges, report, tasks] = await Promise.all([
      this.backlogs.listBacklogs(),
      this.backlogs.allMilestones(),
      this.backlogs.latestMainEvents(),
      this.backlogs.lastMerges(),
      this.readiness.report(),
      this.reads.taskRows(backlogIds),
    ]);
    const backlogs = allBacklogs.filter(({ id }) => backlogIds?.includes(id as number) ?? true);
    const milestones = allMilestones.filter(({ backlogId }) => backlogIds?.includes(backlogId) ?? true);
    const active = milestones.filter(({ status }) => status === 'active');
    const activeTasks = await this.reads.activeTasks(active.map(({ id }) => id));
    return {
      backlogs,
      milestones,
      mainEvents,
      lastMerges,
      readiness: report.items,
      etas: await this.figures.timeLeftOf(active, activeTasks),
      costs: await this.costsOf(milestones),
      tasks,
    };
  }

  /**
   * The cost the Overview's blocks show for the range of `figures`: the facts' own costs for all time, else the cost
   * over the range from kept figures.
   */
  blockCostsOf(
    figures: { costRange: CostRange },
    facts: BacklogFactsRead,
  ): Promise<ReadonlyMap<number, MilestoneCost>> {
    return costsInRange(this.figureReads, figures.costRange, facts.milestones, facts.costs);
  }

  private costsOf(milestones: readonly MilestoneOfBacklog[]): Promise<Map<number, MilestoneCost>> {
    return milestoneCosts(
      this.figureReads,
      milestones.map(({ id }) => id),
    );
  }
}
