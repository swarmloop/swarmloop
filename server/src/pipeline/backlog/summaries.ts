import { Injectable } from '@nestjs/common';
import type { BacklogSummary } from '../../contract/backlog/backlog';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { BacklogSummaryReads } from '../../history/backlog/summary-reads';

/**
 * What the list route answers: a short summary of each backlog from a fixed number of aggregate reads over all
 * backlogs, never a task's description, a decision, an event or a requirement.
 */
@Injectable()
export class BacklogSummaries {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly reads: BacklogSummaryReads,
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
    return backlogs.map((backlog) => {
      const own = milestones.filter((milestone) => milestone.backlogId === backlog.id);
      return {
        name: backlog.name,
        repositories: backlog.repositories,
        mergeMode: backlog.mergeMode,
        paused: backlog.paused,
        milestones: own.map(({ number, title, status }) => ({ number, title, status })),
        changedAt: changedAt.get(backlog.id as number) ?? backlog.createdAt,
        lastMessageAt: lastMessageAt.get(backlog.id as number) ?? null,
      };
    });
  }
}
