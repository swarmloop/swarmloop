import { Logger } from '@nestjs/common';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A milestone as the placement reads it. */
export interface PlacedMilestone {
  id: number;
  number: number;
  queuedAfterId: number | null;
  createdAt: string;
}

/** An `action` event of a backlog: its time and what the action was. */
interface PlacedAction {
  at: string;
  action: string;
  /** `M<number>` on `run milestone` and `accept milestone`. */
  milestone?: string;
}

/** A planner turn as the placement reads it. */
interface PlacedTurn {
  id: number;
  createdAt: string;
  usd: number;
}

interface Placement {
  /** The milestone id each placed turn belongs to. */
  placed: Map<number, number>;
  /** The turns no recorded action places, and what they cost. */
  unplacedTurns: number;
  unplacedUsd: number;
}

interface Start {
  at: number;
  milestoneId: number | null;
}

/** The moments at which the active milestone changed, from the backlog's actions in the order they were recorded. */
function activeChanges(milestones: readonly PlacedMilestone[], actions: readonly PlacedAction[]): Start[] {
  const byNumber = new Map(milestones.map((milestone) => [`M${milestone.number}`, milestone]));
  const started = new Set<number>();
  const changes: Start[] = [];
  const state: { active: PlacedMilestone | null } = { active: null };
  const activate = (at: string, milestone: PlacedMilestone | null) => {
    state.active = milestone;
    if (milestone) started.add(milestone.id);
    changes.push({ at: Date.parse(at), milestoneId: milestone?.id ?? null });
  };
  for (const { at, action, milestone: name } of actions) {
    const named = name === undefined ? undefined : byNumber.get(name);
    if (action === 'run milestone' && !state.active && named) {
      activate(at, named);
    } else if (action === 'run backlog' && !state.active) {
      // The first proposed milestone starts: the lowest number of those not started or accepted yet, that existed then.
      const first = milestones
        .filter((milestone) => !started.has(milestone.id) && Date.parse(milestone.createdAt) <= Date.parse(at))
        .sort((left, right) => left.number - right.number)[0];
      if (first) activate(at, first);
    } else if (action === 'accept milestone' && named && state.active === named) {
      started.add(named.id);
      // The milestone queued behind it becomes active at the same moment.
      activate(at, milestones.find((milestone) => milestone.queuedAfterId === named.id) ?? null);
    }
  }
  return changes;
}

/**
 * The milestone each turn of one backlog began in, by the rule of the backlog's recorded actions: `run milestone` and
 * `run backlog` start a milestone when none is active, `accept milestone` ends it and starts the one queued behind it
 * (by `queued_after_id`). A turn takes the milestone active at its `created_at`; one no action places stays out.
 */
export function placeTurns(
  milestones: readonly PlacedMilestone[],
  actions: readonly PlacedAction[],
  turns: readonly PlacedTurn[],
): Placement {
  const changes = activeChanges(milestones, actions);
  const placement: Placement = { placed: new Map(), unplacedTurns: 0, unplacedUsd: 0 };
  for (const turn of turns) {
    const at = Date.parse(turn.createdAt);
    const change = changes.filter((candidate) => candidate.at <= at).pop();
    if (change?.milestoneId === undefined || change.milestoneId === null) {
      placement.unplacedTurns += 1;
      placement.unplacedUsd += turn.usd;
    } else {
      placement.placed.set(turn.id, change.milestoneId);
    }
  }
  return placement;
}

interface EventRow {
  facts: string;
  created_at: string;
}

function readAction(row: EventRow): PlacedAction | null {
  try {
    const facts = JSON.parse(row.facts) as Record<string, unknown>;
    if (typeof facts.action !== 'string') return null;
    return {
      at: row.created_at,
      action: facts.action,
      ...(typeof facts.milestone === 'string' ? { milestone: facts.milestone } : {}),
    };
  } catch {
    return null;
  }
}

/** Each older planner turn gets the milestone that was active when it began, as far as the backlog's recorded actions show it. */
export class TurnMilestone1798700000000 implements MigrationInterface {
  private readonly logger = new Logger(TurnMilestone1798700000000.name);

  async up(queryRunner: QueryRunner): Promise<void> {
    const backlogs = (await queryRunner.query(`SELECT DISTINCT "backlog_id" AS id FROM "backlog_turns"`)) as {
      id: number;
    }[];
    let unplacedTurns = 0;
    let unplacedUsd = 0;
    for (const { id } of backlogs) {
      const milestones = (await queryRunner.query(
        `SELECT "id", "number", "queued_after_id", "created_at" FROM "backlog_milestones" WHERE "backlog_id" = ? ORDER BY "id"`,
        [id],
      )) as { id: number; number: number; queued_after_id: number | null; created_at: string }[];
      const events = (await queryRunner.query(
        `SELECT "facts", "created_at" FROM "backlog_events" WHERE "backlog_id" = ? AND "kind" = 'action' ORDER BY "id"`,
        [id],
      )) as EventRow[];
      const turns = (await queryRunner.query(
        `SELECT "id", "created_at", "usd" FROM "backlog_turns" WHERE "backlog_id" = ? AND "milestone_id" IS NULL ORDER BY "id"`,
        [id],
      )) as { id: number; created_at: string; usd: number }[];
      const placement = placeTurns(
        milestones.map((row) => ({
          id: row.id,
          number: row.number,
          queuedAfterId: row.queued_after_id,
          createdAt: row.created_at,
        })),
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
      `Planner turns: ${unplacedTurns} older turns, $${unplacedUsd.toFixed(2)}, left in no milestone because no recorded action places them`,
    );
  }

  async down(): Promise<void> {
    // The column belongs to the migration that adds it; the placed values go with it.
  }
}
