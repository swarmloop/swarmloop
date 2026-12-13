import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { BacklogView } from '../../../contract/backlog/backlog';
import type { MoveMilestoneBody } from '../../../contract/commands/backlog-actions';
import { BacklogActionSupport, type Milestone } from './action-support';
import { BacklogQueries } from '../queries';
import { orderByQueue } from '../scheduling/rules';
import { TaskMoves } from './task-moves';

/**
 * Where a queued or a proposed milestone goes among those of its own status; the order lives in `queuedAfterId`.
 * A move changes the order the milestones start in, so the file chain is made again from it in the same write.
 */
@Injectable()
export class MilestoneMoves {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly moves: TaskMoves,
  ) {}

  /**
   * Puts the milestone after `body.after`, or first, and relinks the group in one write. The first queued milestone
   * is queued behind the active one (or behind none), the first proposed one behind none, each other one behind the
   * one before it.
   */
  async moveMilestone(
    actor: string | null,
    name: string,
    number: number,
    body: MoveMilestoneBody,
  ): Promise<BacklogView> {
    const { who, backlog } = await this.support.owned(actor, name);
    // Read, check and write in one transaction: an accept or a run that lands first is seen, never saved over.
    await this.support.write(undefined, async (writers) => {
      const milestones = await writers.milestones(backlog.id as number);
      const milestone = this.support.milestone(milestones, number);
      if (milestone.status !== 'queued' && milestone.status !== 'proposed') {
        throw new ConflictException(`M${number} is ${milestone.status}: only a queued or a proposed milestone moves`);
      }
      const after = this.after(milestones, milestone, body.after);
      const group = orderByQueue(
        milestones
          .filter((other) => other.status === milestone.status)
          .map((other) => ({ ...other, id: other.id as number })),
      );
      const others = group.filter((other) => other.id !== milestone.id);
      const at = after === null ? 0 : others.findIndex((other) => other.id === after.id) + 1;
      const ordered = [
        ...others.slice(0, at),
        group.find((other) => other.id === milestone.id) as (typeof group)[number],
        ...others.slice(at),
      ];
      const first = this.firstLink(milestones, milestone.status);
      for (const [index, placed] of ordered.entries()) {
        const link = index === 0 ? first : ordered[index - 1].id;
        if ((placed.queuedAfterId ?? null) !== link) await writers.saveMilestone({ ...placed, queuedAfterId: link });
      }
      await this.moves.rechain(writers, backlog, who);
      await this.support.record(writers, backlog.id as number, who, 'move milestone', {
        milestone: `M${number}`,
        after: after === null ? 'first' : `M${after.number}`,
      });
    });
    return this.queries.view(name);
  }

  /** The milestone it follows: null for the first place, else one of the same status that is not the milestone itself. */
  private after(milestones: Milestone[], milestone: Milestone, number: number | null): Milestone | null {
    if (number === null) return null;
    if (!Number.isInteger(number)) throw new BadRequestException('after is the number of a milestone, or null');
    const found = this.support.milestone(milestones, number);
    if (found.id === milestone.id) throw new ConflictException(`M${number} cannot follow itself`);
    if (found.status !== milestone.status) {
      throw new ConflictException(
        `M${number} is ${found.status}: M${milestone.number} is ${milestone.status}, so it follows a ${milestone.status} milestone`,
      );
    }
    return found;
  }

  /** What the first milestone of a group is linked to: the active milestone for the queued ones, nothing for the proposed ones. */
  private firstLink(milestones: Milestone[], status: Milestone['status']): number | null {
    if (status !== 'queued') return null;
    const active = milestones
      .filter((other) => other.status === 'active')
      .sort((left, right) => left.number - right.number);
    return active.length === 0 ? null : (active[0].id as number);
  }
}
