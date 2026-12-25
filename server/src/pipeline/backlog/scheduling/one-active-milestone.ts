import { Injectable, Logger } from '@nestjs/common';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { repairActiveMilestones } from './rules';
import type { PassState } from './tick/pass-state';

/** Keeps one active milestone in a backlog: of several, the lowest-numbered stays and the later ones join one queue chain in number order, each followed by its own existing queue. */
@Injectable()
export class OneActiveMilestone {
  private readonly logger = new Logger(OneActiveMilestone.name);

  constructor(private readonly backlogs: BacklogRepository) {}

  async run(state: PassState): Promise<void> {
    for (const backlog of state.backlogs()) {
      const milestones = state.milestonesOf(backlog.id as number);
      const queueable = milestones.map((milestone) => ({ ...milestone, id: milestone.id as number }));
      const moves = repairActiveMilestones(queueable);
      if (moves.length === 0) continue;
      await this.backlogs.transaction(async (writers) => {
        for (const move of moves) {
          const milestone = milestones.find((other) => other.id === move.id) as (typeof milestones)[number];
          await writers.saveMilestone({ ...milestone, status: move.status, queuedAfterId: move.queuedAfterId });
        }
      });
      state.changed(backlog.id as number);
      const numbers = moves.map((move) => `M${queueable.find((other) => other.id === move.id)?.number}`);
      this.logger.log(`backlog ${backlog.name} had more than one active milestone; queued ${numbers.join(', ')}`);
    }
  }
}
