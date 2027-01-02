import { Injectable, Logger } from '@nestjs/common';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { keepOneActiveMilestone, milestonesWithTasks } from './rules';
import type { PassState } from './tick/pass-state';

/** Applies the one rule for which milestone is active (`keepOneActiveMilestone`) to each backlog, paused or not; a backlog where it changes nothing writes nothing. */
@Injectable()
export class OneActiveMilestone {
  private readonly logger = new Logger(OneActiveMilestone.name);

  constructor(private readonly backlogs: BacklogRepository) {}

  async run(state: PassState): Promise<void> {
    for (const backlog of state.backlogs()) {
      const milestones = state.milestonesOf(backlog.id as number);
      const queueable = milestones.map((milestone) => ({ ...milestone, id: milestone.id as number }));
      const moves = keepOneActiveMilestone(queueable, milestonesWithTasks(state.tasksOf(backlog.id as number)));
      if (moves.length === 0) continue;
      await this.backlogs.transaction(async (writers) => {
        for (const move of moves) {
          const milestone = milestones.find((other) => other.id === move.id) as (typeof milestones)[number];
          await writers.saveMilestone({ ...milestone, status: move.status, queuedAfterId: move.queuedAfterId });
        }
      });
      state.changed(backlog.id as number);
      const numbers = moves.map((move) => `M${queueable.find((other) => other.id === move.id)?.number}`);
      this.logger.log(`backlog ${backlog.name} changed which milestone is active or queued: ${numbers.join(', ')}`);
    }
  }
}
