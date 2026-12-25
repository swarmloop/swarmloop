import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { backgroundWork } from '../../../core/runtime/background-work';
import { costsInRange, type CostRange } from '../figures/range-costs';
import { FigureReads } from '../../../history/kept-figures/figure-reads';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogChange, ItemsChange, WatchChange } from '../../../live/change';
import type { MilestoneCost } from '../../../pipeline/backlog/milestone-cost';
import { TaskFigures } from '../../../pipeline/backlog/task-figures';
import { ReadinessService } from '../../../readiness/readiness.service';
import {
  applyChanges,
  estimatesOf,
  milestoneCostsOf,
  milestoneTotalsOf,
  type BacklogFactsRead,
  type FactSources,
  type HeldBacklogFacts,
  type TotaledBacklogFacts,
} from './fact-changes';

export type { BacklogFactsRead, HeldBacklogFacts } from './fact-changes';

/**
 * Reads the backlogs, their milestones, the latest main events, the latest merges, the readiness report and the task
 * rows: each one statement, never a backlog's view. The last read is kept, with every run's figure row: `held` gives
 * it, `reread` reads again, `apply` reads again only what a batch of changes names and lays it over the kept read.
 * Reads, applies and `held` run one after another, so a whole read that ends during an apply is never overwritten by
 * the older base. An apply that fails forgets the kept read, and the next one is a whole read.
 */
@Injectable()
export class BacklogFacts implements OnModuleDestroy {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly reads: BacklogSummaryReads,
    private readonly figures: TaskFigures,
    private readonly readiness: ReadinessService,
    private readonly figureReads: FigureReads,
  ) {}

  private readonly work = backgroundWork.owner('BacklogFacts');
  private kept: HeldBacklogFacts | undefined;
  /** When the result of the readiness report of the kept read last changed. */
  private changedAt: string | null = null;

  private get sources(): FactSources {
    return {
      backlogs: this.backlogs,
      reads: this.reads,
      figures: this.figures,
      readiness: this.readiness,
      figureReads: this.figureReads,
    };
  }

  /** Waits for the read or the batch that is running. */
  async onModuleDestroy(): Promise<void> {
    await this.work.close();
  }

  /** The kept read as it is, with no statement; a whole read when none is kept. */
  held(): Promise<HeldBacklogFacts> {
    return this.work.queue(async () => this.kept ?? this.readWhole());
  }

  /** Reads again, keeps that read and gives it. A read that fails keeps the earlier one, if any, and throws. */
  reread(): Promise<HeldBacklogFacts> {
    return this.work.queue(() => this.readWhole());
  }

  /**
   * Reads again only what the changes name and lays it over the kept read, which it keeps and gives; a whole read when
   * none is kept. A read that fails forgets the kept read, so the next one is whole, and throws.
   */
  apply(changes: readonly WatchChange[], backlogChanges: readonly BacklogChange[]): Promise<HeldBacklogFacts> {
    return this.work.queue(async () => {
      const kept = this.kept;
      if (kept === undefined) return this.readWhole();
      try {
        this.kept = await applyChanges(kept, changes, backlogChanges, this.sources);
      } catch (error) {
        this.kept = undefined;
        throw error;
      }
      return this.kept;
    });
  }

  /**
   * The readiness change a new result of the report makes: an `items` change naming no item once the result changed
   * since the kept read, which `apply` lays over it, and none when nothing is kept (the first read takes the report
   * whole) or the result did not move.
   */
  readinessChanges(): Promise<ItemsChange[]> {
    return this.work.queue(async () => {
      if (this.kept === undefined) return [];
      const { changedAt } = await this.readiness.report();
      if (changedAt === this.changedAt) return [];
      this.changedAt = changedAt;
      return [{ kind: 'items', ids: [] }];
    });
  }

  private async readWhole(): Promise<HeldBacklogFacts> {
    const [facts, runs] = await Promise.all([this.readAll(), this.figureReads.runRows(null)]);
    this.kept = { ...facts, runs };
    return this.kept;
  }

  private async readAll(): Promise<TotaledBacklogFacts> {
    const [backlogs, milestones, mainEvents, lastMerges, report, tasks] = await Promise.all([
      this.backlogs.listBacklogs(),
      this.backlogs.allMilestones(),
      this.backlogs.latestMainEvents(),
      this.backlogs.lastMerges(),
      this.readiness.report(),
      this.reads.taskRows(),
    ]);
    this.changedAt = report.changedAt;
    const [etas, totals] = await Promise.all([
      estimatesOf(this.sources, milestones, tasks),
      milestoneTotalsOf(this.sources, milestones),
    ]);
    return {
      backlogs,
      milestones,
      mainEvents,
      lastMerges,
      readiness: report.items,
      etas,
      costs: milestoneCostsOf(totals, milestones),
      totals,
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
