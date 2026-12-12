import { Injectable } from '@nestjs/common';
import type { ActiveMilestoneSummary, BacklogSummary } from '../../contract/backlog/backlog';
import { settled } from '../../contract/steps/subtask';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../../history/backlog/chat.repository';
import { type MilestoneRow, type SummaryTask, BacklogSummaryReads } from '../../history/backlog/summary-reads';
import { TaskFigures } from './task-figures';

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
    private readonly figures: TaskFigures,
  ) {}

  async list(phases?: PhaseTimes): Promise<BacklogSummary[]> {
    const [backlogs, milestones, changedAt, lastMessageAt] = await timed(phases, 'backlogs', () =>
      Promise.all([
        this.backlogs.listBacklogs(),
        this.reads.milestones(),
        this.reads.changedAt(),
        this.reads.lastMessageAt(),
      ]),
    );
    const active = milestones.filter((milestone) => milestone.status === 'active');
    const ids = active.map((milestone) => milestone.id);
    const tasks = await timed(phases, 'active tasks', () => this.reads.activeTasks(ids));
    const [taskUsd, plannerUsd] = await timed(phases, 'money', () =>
      Promise.all([this.reads.taskSpend(ids), this.chat.usdOfMilestones(ids)]),
    );
    const etaMs = await timed(phases, 'time left', () => this.figures.timeLeftOf(active, tasks));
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
        lastMessageAt: lastMessageAt.get(backlog.id as number) ?? null,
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
}
