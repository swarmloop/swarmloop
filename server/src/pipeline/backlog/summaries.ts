import { Injectable } from '@nestjs/common';
import type { BacklogSummary } from '../../contract/backlog/backlog';
import { type PhaseTimes, timed } from '../../core/output/phase-times';
import type { BacklogRecord } from '../../history/backlog/writers';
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
    return this.summarize(await this.backlogs.listBacklogs(), phases);
  }

  /** The summary of one backlog, from the same reads narrowed to it; null when there is none of this name. */
  async of(name: string): Promise<BacklogSummary | null> {
    const backlog = await this.backlogs.findBacklog(name);
    return backlog === null ? null : (await this.summarize([backlog], undefined, backlog.id))[0];
  }

  /** The summaries of `backlogs`; `only` is the id of the one backlog that narrows each read to it. */
  private async summarize(backlogs: BacklogRecord[], phases?: PhaseTimes, only?: number): Promise<BacklogSummary[]> {
    const [milestones, changedAt, lastMessageAt] = await timed(phases, 'backlogs', () =>
      Promise.all([this.reads.milestones(only), this.reads.changedAt(only), this.reads.lastMessageAt(only)]),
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
