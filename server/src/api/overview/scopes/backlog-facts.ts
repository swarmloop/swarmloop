import { Injectable } from '@nestjs/common';
import type { ReadinessItem } from '../../../contract/views/readiness';
import type { LastMerge, LatestMainEvent, MilestoneOfBacklog } from '../../../history/backlog/record-reads';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../../history/backlog/summary-reads';
import type { BacklogRecord } from '../../../history/backlog/writers';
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
  /** The one milestone estimate of each active milestone, by milestone id. */
  leftMs: ReadonlyMap<number, number | null>;
}

/** Reads the backlogs, their milestones, the latest main events, the latest merges and the readiness report: each one statement, never a backlog's view. */
@Injectable()
export class BacklogFacts {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly reads: BacklogSummaryReads,
    private readonly figures: TaskFigures,
    private readonly readiness: ReadinessService,
  ) {}

  async read(): Promise<BacklogFactsRead> {
    const [backlogs, milestones, mainEvents, lastMerges, report] = await Promise.all([
      this.backlogs.listBacklogs(),
      this.backlogs.allMilestones(),
      this.backlogs.latestMainEvents(),
      this.backlogs.lastMerges(),
      this.readiness.report(),
    ]);
    const active = milestones.filter(({ status }) => status === 'active');
    const tasks = await this.reads.activeTasks(active.map(({ id }) => id));
    return {
      backlogs,
      milestones,
      mainEvents,
      lastMerges,
      readiness: report.items,
      leftMs: await this.figures.timeLeftOf(active, tasks),
    };
  }
}
