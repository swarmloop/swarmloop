import { Logger } from '@nestjs/common';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A milestone as the replay reads it. */
export interface ChainMilestone {
  id: number;
  number: number;
  createdAt: string;
}

/** An `action` event of a backlog as the replay reads it, in the order it was recorded. */
export interface ChainAction {
  at: string;
  action: string;
  /** `M<number>` on `run milestone`, `move milestone` and `accept milestone`. */
  milestone?: string;
  /** `M<number>` or `first` on `move milestone`: the place the milestone went to. */
  after?: string;
}

/** The moment the active milestone changed, and to which one (null: none is active). */
interface ActiveChange {
  at: number;
  milestoneId: number | null;
}

/** A planner turn as the placement reads it. */
interface ChainTurn {
  id: number;
  createdAt: string;
  usd: number;
}

interface Placement {
  /** The milestone id each placed turn belongs to. */
  placed: Map<number, number>;
  unplacedTurns: number;
  unplacedUsd: number;
}

/**
 * The queue of one backlog as its recorded actions build it: the active milestone, the queued chain and the proposed
 * order, the same rule as `queueMilestones` and `orderByQueue` in the scheduling rules, over plain data.
 */
class QueueModel {
  private active: number | null = null;
  private readonly queued: number[] = [];
  private readonly proposed: number[] = [];
  private readonly known = new Set<number>();
  readonly changes: ActiveChange[] = [];

  constructor(private readonly milestones: readonly ChainMilestone[]) {}

  apply(event: ChainAction): void {
    const at = Date.parse(event.at);
    this.learn(at);
    const target = this.idOf(event.milestone);
    if (event.action === 'run milestone') this.runMilestone(at, target);
    else if (event.action === 'run backlog') this.runBacklog(at);
    else if (event.action === 'move milestone') this.move(target, event.after);
    else if (event.action === 'accept milestone') this.accept(at, target);
  }

  private idOf(name: string | undefined): number | undefined {
    return this.milestones.find((milestone) => `M${milestone.number}` === name)?.id;
  }

  /** The milestones that existed at `at` and are in no list yet are proposed, in number order. */
  private learn(at: number): void {
    const fresh = this.milestones
      .filter((milestone) => !this.known.has(milestone.id) && Date.parse(milestone.createdAt) <= at)
      .sort((left, right) => left.number - right.number);
    for (const milestone of fresh) {
      this.known.add(milestone.id);
      this.proposed.push(milestone.id);
    }
  }

  private runMilestone(at: number, id: number | undefined): void {
    if (id === undefined || !this.proposed.includes(id)) return;
    this.proposed.splice(this.proposed.indexOf(id), 1);
    this.enqueue(at, id);
  }

  private runBacklog(at: number): void {
    for (const id of this.proposed.splice(0)) this.enqueue(at, id);
  }

  /** The milestone is active when none is, else it goes to the end of the chain. */
  private enqueue(at: number, id: number): void {
    if (this.active === null) this.activate(at, id);
    else this.queued.push(id);
  }

  /** Moves a queued or a proposed milestone within its own list; an event without a usable place is skipped. */
  private move(id: number | undefined, after: string | undefined): void {
    const group = [this.queued, this.proposed].find((list) => id !== undefined && list.includes(id));
    if (id === undefined || !group || after === undefined) return;
    const anchor = this.idOf(after);
    // The first queued milestone follows the active one, so a place after the active milestone is the first place.
    const first = after === 'first' || (anchor !== undefined && anchor === this.active && group === this.queued);
    if (!first && (anchor === undefined || anchor === id || !group.includes(anchor))) return;
    group.splice(group.indexOf(id), 1);
    group.splice(first || anchor === undefined ? 0 : group.indexOf(anchor) + 1, 0, id);
  }

  /** Only the active milestone is accepted; the head of the chain becomes active at the same moment. */
  private accept(at: number, id: number | undefined): void {
    if (id === undefined || id !== this.active) return;
    this.activate(at, this.queued.shift() ?? null);
  }

  private activate(at: number, id: number | null): void {
    this.active = id;
    this.changes.push({ at, milestoneId: id });
  }
}

/** The moments at which the active milestone changed, from the backlog's actions in the order they were recorded. */
function activeChanges(milestones: readonly ChainMilestone[], actions: readonly ChainAction[]): ActiveChange[] {
  const model = new QueueModel(milestones);
  for (const action of actions) model.apply(action);
  return model.changes;
}

/** A turn takes the milestone active at its `created_at`; one no recorded action places stays out and is counted. */
export function placeTurnsByChain(
  milestones: readonly ChainMilestone[],
  actions: readonly ChainAction[],
  turns: readonly ChainTurn[],
): Placement {
  const changes = activeChanges(milestones, actions);
  const placement: Placement = { placed: new Map(), unplacedTurns: 0, unplacedUsd: 0 };
  for (const turn of turns) {
    const at = Date.parse(turn.createdAt);
    const milestoneId = changes.filter((change) => change.at <= at).pop()?.milestoneId ?? null;
    if (milestoneId === null) {
      placement.unplacedTurns += 1;
      placement.unplacedUsd += turn.usd;
    } else {
      placement.placed.set(turn.id, milestoneId);
    }
  }
  return placement;
}

interface EventRow {
  facts: string;
  created_at: string;
}

function readAction(row: EventRow): ChainAction | null {
  try {
    const facts = JSON.parse(row.facts) as Record<string, unknown>;
    if (typeof facts.action !== 'string') return null;
    return {
      at: row.created_at,
      action: facts.action,
      ...(typeof facts.milestone === 'string' ? { milestone: facts.milestone } : {}),
      ...(typeof facts.after === 'string' ? { after: facts.after } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Places the older turns that foundation's turn-milestone migration left empty: accept clears the next milestone's
 * `queued_after_id`, so the replay keeps the queue in memory instead. It touches only turns with no milestone.
 */
export class TurnMilestoneChain1798900000000 implements MigrationInterface {
  private readonly logger = new Logger(TurnMilestoneChain1798900000000.name);

  async up(queryRunner: QueryRunner): Promise<void> {
    const backlogs = (await queryRunner.query(
      `SELECT DISTINCT "backlog_id" AS id FROM "backlog_turns" WHERE "milestone_id" IS NULL`,
    )) as { id: number }[];
    let unplacedTurns = 0;
    let unplacedUsd = 0;
    for (const { id } of backlogs) {
      const milestones = (await queryRunner.query(
        `SELECT "id", "number", "created_at" FROM "backlog_milestones" WHERE "backlog_id" = ? ORDER BY "id"`,
        [id],
      )) as { id: number; number: number; created_at: string }[];
      const events = (await queryRunner.query(
        `SELECT "facts", "created_at" FROM "backlog_events" WHERE "backlog_id" = ? AND "kind" = 'action' ORDER BY "id"`,
        [id],
      )) as EventRow[];
      const turns = (await queryRunner.query(
        `SELECT "id", "created_at", "usd" FROM "backlog_turns" WHERE "backlog_id" = ? AND "milestone_id" IS NULL ORDER BY "id"`,
        [id],
      )) as { id: number; created_at: string; usd: number }[];
      const placement = placeTurnsByChain(
        milestones.map((row) => ({ id: row.id, number: row.number, createdAt: row.created_at })),
        events.flatMap((row) => readAction(row) ?? []),
        turns.map((row) => ({ id: row.id, createdAt: row.created_at, usd: row.usd })),
      );
      for (const [turnId, milestoneId] of placement.placed) {
        await queryRunner.query(`UPDATE "backlog_turns" SET "milestone_id" = ? WHERE "id" = ?`, [milestoneId, turnId]);
      }
      unplacedTurns += placement.unplacedTurns;
      unplacedUsd += placement.unplacedUsd;
    }
    this.logger.log(
      `Planner turns: ${unplacedTurns} older turns, $${unplacedUsd.toFixed(2)}, still in no milestone because no recorded action places them`,
    );
  }

  async down(): Promise<void> {
    // The column belongs to the migration that adds it; the placed values go with it.
  }
}
