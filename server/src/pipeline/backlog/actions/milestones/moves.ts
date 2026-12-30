import { ConflictException, Injectable } from '@nestjs/common';
import type { BacklogItemsPart } from '../../../../contract/backlog/chat';
import type { MoveMilestoneBody } from '../../../../contract/commands/backlog-actions';
import type { BacklogWriters } from '../../../../history/backlog/writers';
import { BacklogActionSupport, outcome, type Backlog, type Milestone } from '../action-support';
import { BacklogQueries } from '../../queries';
import { checkMilestoneOrder, checkTransition, orderByQueue, queueMilestones } from '../../scheduling/rules';
import { TaskMoves } from '../task-moves';

/** The milestones with their ids as numbers, as the queue and order rules read them. */
function withIds(milestones: Milestone[]) {
  return milestones.map((milestone) => ({ ...milestone, id: milestone.id as number }));
}

/** What one start queues: the milestones it chooses, and the action it records with its facts. */
interface Queue {
  chosen: Milestone[];
  action: string;
  facts: Record<string, string>;
}

/**
 * Where a queued or a proposed milestone goes among those of its own status, and the starts that queue milestones (Run
 * milestone and Run backlog). The order lives in `queuedAfterId`. A start or a move changes the order the milestones start
 * in, so it is checked against the tasks' needs and the file chain is made again from it in the same write.
 */
@Injectable()
export class MilestoneMoves {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly moves: TaskMoves,
  ) {}

  /** Starts the milestone when none is active; while one is active it queues behind the end of the queue, by the rule Run backlog uses. */
  async runMilestone(actor: string | null, name: string, number: number): Promise<BacklogItemsPart> {
    return this.queue(actor, name, (milestones) => {
      const milestone = this.support.milestone(milestones, number);
      checkTransition(milestone.status, 'active');
      return { chosen: [milestone], action: 'run milestone', facts: { milestone: `M${number}` } };
    });
  }

  /** Queues every proposed milestone in number order: the first starts when none is active, the others wait behind it or behind the queue. */
  async runBacklog(actor: string | null, name: string): Promise<BacklogItemsPart> {
    return this.queue(actor, name, (milestones) => {
      const proposed = milestones.filter((milestone) => milestone.status === 'proposed');
      if (proposed.length === 0) throw new ConflictException('the backlog has no proposed milestone to run');
      return { chosen: proposed, action: 'run backlog', facts: { milestones: String(proposed.length) } };
    });
  }

  /**
   * Puts the milestone after `body.after`, or first, and relinks the group in one write. The first queued milestone
   * is queued behind the active one (or behind none), the first proposed one behind none, each other one behind the
   * one before it. A queued milestone that is moved is refused when the new queue puts a milestone ahead of one its tasks need.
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
      const linked = await this.relink(writers, milestones, milestone.status, ordered);
      const tasks = await writers.tasks(backlog.id as number);
      if (milestone.status === 'queued') {
        const queued = linked.filter((other) => other.status === 'queued').map((other) => other.id as number);
        // The moved milestone's own needs are refused in full, stored before the move or not; the rest of the queue
        // is refused only for a break the move makes.
        checkMilestoneOrder(withIds(linked), tasks, [milestone.id as number]);
        checkMilestoneOrder(
          withIds(linked),
          tasks,
          queued.filter((id) => id !== milestone.id),
          withIds(milestones),
        );
      }
      await this.moves.rechain(writers, backlog, { tasks, milestones: linked });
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

  /**
   * Runs one start in one transaction: the milestones are read there, `choose` checks them and says what the start
   * queues, and the queue is written with the action that asked for it.
   */
  private async queue(
    actor: string | null,
    name: string,
    choose: (milestones: Milestone[]) => Queue,
  ): Promise<BacklogItemsPart> {
    const { who, backlog } = await this.support.owned(actor, name);
    const change = await this.support.change(undefined, name, async (writers) => {
      const milestones = await writers.milestones(backlog.id as number);
      const { chosen, action, facts } = choose(milestones);
      await this.writeQueue(writers, who, backlog, milestones, chosen, action, facts);
    });
    return outcome<undefined>(this.queries, change);
  }

  /**
   * The moves of the queue rule for `chosen`, written in the caller's transaction. The tasks are read once; the order the
   * moves make is checked before anything is saved, and the file chain is made again from it.
   */
  private async writeQueue(
    writers: BacklogWriters,
    who: string,
    backlog: Backlog,
    milestones: Milestone[],
    chosen: Milestone[],
    action: string,
    facts: Record<string, string>,
  ): Promise<void> {
    const known = withIds(milestones);
    const moves = queueMilestones(withIds(chosen), known);
    const tasks = await writers.tasks(backlog.id as number);
    const after = known.map((milestone) => {
      const move = moves.find((other) => other.id === milestone.id);
      return move ? { ...milestone, ...move } : milestone;
    });
    checkMilestoneOrder(
      after,
      tasks,
      moves.map((move) => move.id),
    );
    for (const move of moves) {
      const milestone = milestones.find((other) => other.id === move.id) as Milestone;
      await writers.saveMilestone({ ...milestone, status: move.status, queuedAfterId: move.queuedAfterId });
    }
    await this.moves.rechain(writers, backlog, { tasks, milestones: after });
    await this.support.record(writers, backlog.id as number, who, action, facts);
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
