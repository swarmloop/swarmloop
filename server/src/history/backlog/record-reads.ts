import type { EntityManager } from 'typeorm';
import { Brackets, In, IsNull, Not } from 'typeorm';
import type { MilestoneStatus, RunBacklog } from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { RunEntity } from '../entities';
import { rows } from '../database/raw-query';
import { jsonText, likeAnyCase } from '../database/sql-dialect';
import { mergedRunSql } from '../run-state';
import {
  BacklogEntity,
  BacklogEventEntity,
  DecisionEntity,
  MilestoneEntity,
  RequirementEntity,
} from './backlog.entities';
import { isPlannedRun, isStartedRun } from './task-rows';
import {
  toBacklog,
  toEvent,
  toMilestone,
  toRequirement,
  toTasks,
  type BacklogEventRecord,
  type BacklogRecord,
  type BacklogTaskRecord,
  type DecisionRecord,
  type MilestoneRecord,
  type RequirementRecord,
} from './writers';

/** A milestone with the backlog it belongs to, as `allMilestones` reads it. */
export interface MilestoneOfBacklog {
  backlogName: string;
  backlogId: number;
  id: number;
  number: number;
  title: string;
  goal: string;
  status: MilestoneStatus;
}

/** The newest main event of a repository in a backlog, as `latestMainEvents` reads it. */
export interface LatestMainEvent {
  backlogId: number;
  repository: string;
  kind: 'main-red' | 'main-green';
}

/** When a backlog's latest task merged, as `lastMerges` reads it. */
export interface LastMerge {
  backlogId: number;
  doneAt: string;
}

export async function listBacklogs(manager: EntityManager): Promise<BacklogRecord[]> {
  return (await manager.find(BacklogEntity, { order: { id: 'ASC' } })).map(toBacklog);
}

export async function findBacklog(manager: EntityManager, name: string): Promise<BacklogRecord | null> {
  const row = await manager.findOne(BacklogEntity, { where: { name } });
  return row ? toBacklog(row) : null;
}

/** Whether the backlog exists and is not paused, as stored now: the read a step makes right before it changes something. */
export async function isOpen(manager: EntityManager, id: number): Promise<boolean> {
  const row = await manager.findOne(BacklogEntity, { where: { id } });
  return row !== null && !row.paused;
}

export async function milestones(manager: EntityManager, backlogId: number): Promise<MilestoneRecord[]> {
  const rows = await manager.find(MilestoneEntity, { where: { backlogId }, order: { number: 'ASC' } });
  return rows.map(toMilestone);
}

/** The slugs of a backlog's tasks in plan order, the order its page lists them in. */
export async function taskSlugs(manager: EntityManager, backlogId: number): Promise<string[]> {
  const rows = await manager.find(RunEntity, {
    select: { taskId: true },
    where: { backlogId },
    order: { position: 'ASC', id: 'ASC' },
  });
  return rows.map((row) => row.taskId as string);
}

export async function requirements(manager: EntityManager, backlogId: number): Promise<RequirementRecord[]> {
  const held = await milestones(manager, backlogId);
  if (held.length === 0) return [];
  const rows = await manager.find(RequirementEntity, {
    where: { milestoneId: In(held.map((milestone) => milestone.id as number)) },
    order: { id: 'ASC' },
  });
  return rows.map(toRequirement);
}

/** The task whose started run has this key; a task whose run is still planned has no run key. */
export async function findTaskByRunKey(manager: EntityManager, runKey: string): Promise<BacklogTaskRecord | null> {
  const row = await manager.findOne(RunEntity, { where: { key: runKey, backlogId: Not(IsNull()) } });
  if (!row || isPlannedRun(row)) return null;
  return (await toTasks(manager, [row]))[0];
}

/**
 * The task a run belongs to: its own, else the one of the nearest run above it that holds a task (its epic, or the
 * epic of its part); null for a run outside a backlog.
 */
export async function findTaskOfRun(manager: EntityManager, run: RunEntity): Promise<BacklogTaskRecord | null> {
  const visited = new Set<number>();
  let current: RunEntity | null = run;
  while (current && !visited.has(current.id)) {
    const own = await findTaskByRunKey(manager, current.key);
    if (own) return own;
    visited.add(current.id);
    if (current.parentRunId === null) return null;
    current = await manager.findOne(RunEntity, { where: { id: current.parentRunId } });
  }
  return null;
}

/**
 * For each run key, the key of the backlog task run it belongs to: its own, or its epic's. A key of no task is left
 * out. It reads only the key, parent and backlog columns, whatever the number of keys.
 */
export async function taskKeysOf(manager: EntityManager, runKeys: string[]): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  if (runKeys.length === 0) return owners;
  const runs = await manager.find(RunEntity, {
    select: { key: true, backlogId: true, parentRunId: true },
    where: { key: In(runKeys) },
  });
  for (const run of runs) if (run.backlogId !== null) owners.set(run.key, run.key);
  const parentIds = runs.flatMap((run) =>
    run.backlogId === null && run.parentRunId !== null ? [run.parentRunId] : [],
  );
  if (parentIds.length === 0) return owners;
  const parents = await manager.find(RunEntity, {
    select: { id: true, key: true },
    where: { id: In(parentIds), backlogId: Not(IsNull()) },
  });
  const keyOfParent = new Map(parents.map((parent) => [parent.id, parent.key]));
  for (const run of runs) {
    const parent = run.parentRunId === null ? undefined : keyOfParent.get(run.parentRunId);
    if (run.backlogId === null && parent !== undefined) owners.set(run.key, parent);
  }
  return owners;
}

/** The backlog, milestone and task slug of each run key that a task holds; other keys are left out. */
export async function labelsFor(manager: EntityManager, runKeys: string[]): Promise<Map<string, RunBacklog>> {
  const labels = new Map<string, RunBacklog>();
  if (runKeys.length === 0) return labels;
  const runs = await manager.find(RunEntity, { where: { key: In(runKeys), backlogId: Not(IsNull()) } });
  const backlogs = new Map((await manager.find(BacklogEntity)).map((row) => [row.id, row.name]));
  const milestoneNumbers = new Map((await manager.find(MilestoneEntity)).map((row) => [row.id, row.number]));
  for (const run of runs) {
    const name = backlogs.get(run.backlogId as number);
    if (name === undefined) continue;
    labels.set(run.key, {
      name,
      milestone: run.milestoneId === null ? null : (milestoneNumbers.get(run.milestoneId) ?? null),
      task: run.taskId as string,
      ...(run.fixesMain === null ? {} : { fixesMain: run.fixesMain }),
    });
  }
  return labels;
}

/**
 * The accepted milestones of every backlog, by backlog and number, with the keys of the started runs of their
 * tasks in plan order. It reads only the columns it uses: no milestone goal, no run prompt or JSON column.
 */
export async function acceptedMilestoneRuns(manager: EntityManager): Promise<AcceptedMilestone[]> {
  const accepted = await manager.find(MilestoneEntity, {
    select: { id: true, backlogId: true, number: true, title: true },
    where: { status: 'accepted' },
    order: { backlogId: 'ASC', number: 'ASC' },
  });
  if (accepted.length === 0) return [];
  const backlogs = new Map(
    (await manager.find(BacklogEntity, { select: { id: true, name: true } })).map((row) => [row.id, row.name]),
  );
  const runs = await manager.find(RunEntity, {
    select: {
      milestoneId: true,
      key: true,
      status: true,
      taskStatus: true,
      state: true,
      stateReason: true,
      mergeOutcome: true,
      currentStep: true,
      ownerSince: true,
      agentCalls: true,
    },
    where: { milestoneId: In(accepted.map((milestone) => milestone.id)) },
    order: { position: 'ASC', id: 'ASC' },
  });
  return accepted.flatMap((milestone) => {
    const backlog = backlogs.get(milestone.backlogId);
    if (backlog === undefined) return [];
    const runKeys = runs.filter((run) => run.milestoneId === milestone.id && isStartedRun(run)).map((run) => run.key);
    return [{ backlog, number: milestone.number, title: milestone.title, runKeys }];
  });
}

/** Which of the given milestones of a backlog (by name and numbers) are accepted: their status columns only, no run or task. */
export async function acceptedAmong(manager: EntityManager, backlog: string, numbers: number[]): Promise<number[]> {
  const found = await manager.findOne(BacklogEntity, { select: { id: true }, where: { name: backlog } });
  if (found === null || numbers.length === 0) return [];
  const milestones = await manager.find(MilestoneEntity, {
    select: { number: true },
    where: { backlogId: found.id, number: In(numbers), status: 'accepted' },
  });
  return milestones.map((milestone) => milestone.number);
}

export async function decisions(manager: EntityManager, backlogId: number): Promise<DecisionRecord[]> {
  return manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'ASC' } });
}

/** The newest `count` decisions, oldest first, and how many the backlog has; none are read for a count of 0. */
export async function decisionTail(
  manager: EntityManager,
  backlogId: number,
  count: number,
): Promise<{ added: DecisionRecord[]; total: number }> {
  const [newest, total] = await Promise.all([
    count > 0 ? manager.find(DecisionEntity, { where: { backlogId }, order: { id: 'DESC' }, take: count }) : [],
    manager.count(DecisionEntity, { where: { backlogId } }),
  ]);
  return { added: newest.reverse(), total };
}

/** The newest events first. */
export async function events(manager: EntityManager, backlogId: number, limit: number): Promise<BacklogEventRecord[]> {
  const rows = await manager.find(BacklogEventEntity, { where: { backlogId }, order: { id: 'DESC' }, take: limit });
  return rows.map(toEvent);
}

/** The newest change of a task's description, read over the whole backlog with no window; null when it never changed. */
export async function lastDescriptionChange(
  manager: EntityManager,
  backlogId: number,
  slug: string,
): Promise<BacklogEventRecord | null> {
  const row = await manager
    .createQueryBuilder(BacklogEventEntity, 'event')
    .where('event.backlog_id = :backlogId', { backlogId })
    .andWhere("event.kind = 'action'")
    .andWhere(`${jsonText('event.facts', 'action')} = 'change task'`)
    .andWhere(`${jsonText('event.facts', 'task')} = :slug`, { slug })
    .andWhere(`${jsonText('event.facts', 'before')} IS NOT NULL`)
    .orderBy('event.id', 'DESC')
    .getOne();
  return row === null ? null : toEvent(row);
}

/** Whether the backlog has an event with this key. */
export async function hasEvent(manager: EntityManager, backlogId: number, key: string): Promise<boolean> {
  return (await manager.count(BacklogEventEntity, { where: { backlogId, eventKey: key } })) > 0;
}

/** The kind of the newest main event (`main-red` or `main-green`) of a repository in a backlog, or null when there is none. */
export async function latestMainEvent(
  manager: EntityManager,
  backlogId: number,
  repository: string,
): Promise<'main-red' | 'main-green' | null> {
  const escaped = repository.replace(/[\\%_]/g, (char) => `\\${char}`);
  const row = await manager
    .createQueryBuilder(BacklogEventEntity, 'event')
    .where('event.backlog_id = :backlogId', { backlogId })
    .andWhere(`${likeAnyCase('event.event_key', ':pattern')} ESCAPE '\\'`, { pattern: `main-%:${escaped}:%` })
    .orderBy('event.id', 'DESC')
    .getOne();
  return row === null ? null : (row.kind as 'main-red' | 'main-green');
}

/** The newest main event (`main-red` or `main-green`) of each repository of each backlog, in one statement. */
export function latestMainEvents(manager: EntityManager): Promise<LatestMainEvent[]> {
  const repository = (alias: string): string => jsonText(`${alias}.facts`, 'repository');
  const main = (alias: string): string => `${alias}.kind IN ('main-red', 'main-green')`;
  return rows<LatestMainEvent>(
    manager,
    `SELECT event.backlog_id AS "backlogId", ${repository('event')} AS "repository", event.kind AS "kind"
       FROM backlog_events event
       WHERE ${main('event')} AND event.id = (
         SELECT MAX(later.id) FROM backlog_events later
         WHERE later.backlog_id = event.backlog_id AND ${main('later')}
           AND ${repository('later')} = ${repository('event')})
       ORDER BY event.backlog_id, event.id`,
  );
}

/**
 * When the latest task of each backlog merged, in one statement: its top-level runs that merged, in a milestone or
 * not, as the status a task shows tells it (the settled status it keeps, else its run's own outcome). A backlog with
 * no merged task gives no entry.
 */
export function lastMerges(manager: EntityManager): Promise<LastMerge[]> {
  return rows<LastMerge>(
    manager,
    `SELECT run.backlog_id AS "backlogId", MAX(run.done_at) AS "doneAt" FROM runs run
       WHERE run.backlog_id IS NOT NULL AND run.parent_run_id IS NULL AND run.done_at IS NOT NULL
         AND CASE WHEN run.task_status IN ('merged', 'skipped') THEN run.task_status = 'merged'
           ELSE ${mergedRunSql('run')} END
       GROUP BY run.backlog_id ORDER BY run.backlog_id`,
  );
}

/** Every milestone of every backlog, in one statement, ordered by backlog id and milestone number. */
export function allMilestones(manager: EntityManager): Promise<MilestoneOfBacklog[]> {
  return rows<MilestoneOfBacklog>(
    manager,
    `SELECT backlog.name AS "backlogName", backlog.id AS "backlogId", milestone.id AS id, milestone.number AS number,
         milestone.title AS title, milestone.goal AS goal, milestone.status AS status
       FROM backlog_milestones milestone JOIN backlogs backlog ON backlog.id = milestone.backlog_id
       ORDER BY backlog.id, milestone.number, milestone.id`,
  );
}

/** Backlog tasks on the whole server that hold a place: their run, or a subtask of their run, is working. */
export function heldPlaces(manager: EntityManager): Promise<number> {
  return manager
    .createQueryBuilder(RunEntity, 'run')
    .where('run.backlogId IS NOT NULL')
    .andWhere(
      new Brackets((working) =>
        working
          .where('run.state = :working')
          .orWhere('EXISTS (SELECT 1 FROM runs sub WHERE sub.parent_run_id = run.id AND sub.state = :working)'),
      ),
      { working: 'working' },
    )
    .getCount();
}
