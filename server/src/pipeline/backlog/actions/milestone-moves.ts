import { ConflictException, Injectable } from '@nestjs/common';
import type { BacklogItemsPart } from '../../../contract/backlog/chat';
import type { MoveMilestoneBody } from '../../../contract/commands/backlog-actions';
import type { BacklogWriters } from '../../../history/backlog/writers';
import { BacklogActionSupport, outcome, type Milestone } from './action-support';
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
  ): Promise<BacklogItemsPart> {
    const { who, backlog } = await this.support.owned(actor, name);
    // Read, check and write in one transaction: an accept or a run that lands first is seen, never saved over.
    const change = await this.support.change(undefined, name, async (writers) => {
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
      await this.relink(writers, milestones, milestone.status, ordered);
      await this.moves.rechain(writers, backlog, who);
      await this.support.record(writers, backlog.id as number, who, 'move milestone', {
        milestone: `M${number}`,
        after: after === null ? 'first' : `M${after.number}`,
      });
    });
    return outcome<undefined>(this.queries, change);
  }

  /**
   * Links the milestones of one status group in `ordered`, saving only those whose link changes: the first one to the
   * active milestone for the queued ones and to nothing for the proposed ones, each other one to the one before it.
   * Gives back `milestones` as they are stored after the links.
   */
  async relink(
    writers: BacklogWriters,
    milestones: Milestone[],
    status: Milestone['status'],
    ordered: Milestone[],
  ): Promise<Milestone[]> {
    const first = this.firstLink(milestones, status);
    const saved = new Map<number, Milestone>();
    for (const [index, placed] of ordered.entries()) {
      const link = index === 0 ? first : (ordered[index - 1].id as number);
      if ((placed.queuedAfterId ?? null) !== link) {
        saved.set(placed.id as number, await writers.saveMilestone({ ...placed, queuedAfterId: link }));
      }
    }
    return milestones.map((milestone) => saved.get(milestone.id as number) ?? milestone);
  }

  /** The milestone it follows: null for the first place, else one of the same status that is not the milestone itself. */
  private after(milestones: Milestone[], milestone: Milestone, number: number | null): Milestone | null {
    if (number === null) return null;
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
