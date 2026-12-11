import { Injectable } from '@nestjs/common';
import type { ActiveMilestoneSummary, BacklogSummary } from '../../contract/backlog/backlog';
import { settled } from '../../contract/steps/subtask';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import type { LiveRun } from '../../eta/eta.types';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { type MilestoneRow, type SummaryTask, BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { RunWaitLog } from '../../history/waits/run-wait.log';
import { EtaSummary } from '../eta-summary';
import { milestoneEta } from './milestone-cost';
import { liveRunOf } from './task-figures';

/** What the list answers about the active milestones: the time left of each, by milestone id. */
type EtaByMilestone = ReadonlyMap<number, number | null>;

/**
 * What the list route answers: a short summary of each backlog from a fixed number of aggregate reads over all
 * backlogs, never a task's description, a decision, an event or a requirement.
 */
@Injectable()
export class BacklogSummaries {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly reads: BacklogSummaryReads,
    private readonly chat: BacklogChatRepository,
    private readonly waitLog: RunWaitLog,
    private readonly etas: EtaSummary,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async list(phases?: PhaseTimes): Promise<BacklogSummary[]> {
    const [backlogs, milestones, changedAt] = await timed(phases, 'backlogs', () =>
      Promise.all([this.backlogs.listBacklogs(), this.reads.milestones(), this.reads.changedAt()]),
    );
    const active = milestones.filter((milestone) => milestone.status === 'active');
    const ids = active.map((milestone) => milestone.id);
    const tasks = await timed(phases, 'active tasks', () => this.reads.activeTasks(ids));
    const [taskUsd, plannerUsd] = await timed(phases, 'money', () =>
      Promise.all([this.reads.taskSpend(ids), this.chat.usdOfMilestones(ids)]),
    );
    const etaMs = await timed(phases, 'time left', () => this.timeLeft(active, tasks));
    return backlogs.map((backlog) => {
      const own = milestones.filter((milestone) => milestone.backlogId === backlog.id);
      const current = own.find((milestone) => milestone.status === 'active');
      return {
        name: backlog.name,
        repositories: backlog.repositories,
        mergeMode: backlog.mergeMode,
        paused: backlog.paused,
        milestones: own.map(({ number, title, status }) => ({ number, title, status })),
        active:
          current === undefined
            ? null
            : this.activeOf(current, tasks, {
                usd: (taskUsd.get(current.id) ?? 0) + (plannerUsd.get(current.id) ?? 0),
                etaMs: etaMs.get(current.id) ?? null,
              }),
        changedAt: changedAt.get(backlog.id as number) ?? backlog.createdAt,
      };
    });
  }

  private activeOf(
    milestone: MilestoneRow,
    tasks: readonly SummaryTask[],
    figures: Pick<ActiveMilestoneSummary, 'usd' | 'etaMs'>,
  ): ActiveMilestoneSummary {
    const own = tasks.filter((task) => task.milestoneId === milestone.id);
    return { number: milestone.number, settled: own.filter(settled).length, total: own.length, ...figures };
  }

  /** The time left of each active milestone, worked out as a milestone's view works it out. */
  private async timeLeft(active: readonly MilestoneRow[], tasks: readonly SummaryTask[]): Promise<EtaByMilestone> {
    const started = tasks.flatMap((task) => (task.run === null ? [] : [task.run]));
    const [waits, table] = await Promise.all([this.waitLog.waitsOf(started.map((run) => run.id)), this.etas.table()]);
    const lives = new Map<string, LiveRun>(
      started.map((run) => [
        run.key,
        liveRunOf(
          run,
          (waits.get(run.id) ?? []).map((wait) => ({ from: wait.startedAt, to: wait.endedAt })),
        ),
      ]),
    );
    const now = this.clock.iso();
    return new Map(
      active.map((milestone) => {
        const own = tasks
          .filter((task) => task.milestoneId === milestone.id)
          .map(({ slug, status, depends, run }) => ({ slug, status, depends, runKey: run?.key ?? null }));
        return [milestone.id, milestoneEta(own, lives, table, this.config.env.BACKLOG_PARALLEL, now)] as const;
      }),
    );
  }
}
