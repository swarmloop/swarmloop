import { Injectable } from '@nestjs/common';
import { costsInRange, type CostRange } from '../figures/range-costs';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogChange, WatchChange } from '../../../live/change';
import type { MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { TaskFigures } from '../../../pipeline/backlog/task-figures';
import { ReadinessService } from '../../../readiness/readiness.service';
import {
  applyChanges,
  estimatesOf,
  milestoneCostsOf,
  type BacklogFactsRead,
  type FactSources,
  type HeldBacklogFacts,
} from './fact-changes';

export type { BacklogFactsRead } from './fact-changes';

/**
 * Reads the backlogs, their milestones, the latest main events, the latest merges, the readiness report and the task
 * rows: each one statement, never a backlog's view. The last read is kept, with every run's figure row: `current` gives
 * it, `reread` reads again, `apply` reads again only what a batch of changes names and lays it over the kept read. The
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

  private kept: HeldBacklogFacts | undefined;

  private get sources(): FactSources {
    return {
      backlogs: this.backlogs,
      reads: this.reads,
      figures: this.figures,
      readiness: this.readiness,
      figureReads: this.figureReads,
    };
  }

  /** The kept read with the costs read now; a whole read when none is kept. */
  async current(): Promise<BacklogFactsRead> {
    const kept = this.kept;
    if (kept === undefined) return this.reread();
    const [costs, tasks] = await Promise.all([milestoneCostsOf(this.sources, kept.milestones), this.reads.taskRows()]);
    return { ...kept, costs, tasks };
  }

  /** Reads again, keeps that read and gives it. A read that fails keeps the earlier one, if any, and throws. */
  async reread(): Promise<HeldBacklogFacts> {
    const [facts, runs] = await Promise.all([this.readAll(), this.figureReads.runRows(null)]);
    this.kept = { ...facts, runs };
    return this.kept;
  }

  /**
   * Reads again only what the changes name and lays it over the kept read, which it keeps and gives; a whole read when
   * none is kept. A read that fails keeps the earlier one and throws. One batch at a time.
   */
  async apply(changes: readonly WatchChange[], backlogChanges: readonly BacklogChange[]): Promise<HeldBacklogFacts> {
    if (this.kept === undefined) return this.reread();
    this.kept = await applyChanges(this.kept, changes, backlogChanges, this.sources);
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
    return {
      backlogs,
      milestones,
      mainEvents,
      lastMerges,
      readiness: report.items,
      etas: await estimatesOf(this.sources, milestones),
      costs: await milestoneCostsOf(this.sources, milestones),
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
}
