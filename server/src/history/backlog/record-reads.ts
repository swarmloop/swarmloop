import type { EntityManager } from 'typeorm';
import { In, IsNull, MoreThanOrEqual, Not } from 'typeorm';
import type { MilestoneStatus, RunBacklog } from '../../contract/backlog/backlog';
import type { AcceptedMilestone } from '../../contract/views/overview/done';
import { RunEntity } from '../entities';
import { rows } from '../database/raw-query';
import { jsonText } from '../database/sql-dialect';
import { mergedRunSql, stepRunsSql } from '../run-state';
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
  type BacklogEventRecord,
  type BacklogRecord,
  type BacklogTaskRecord,
  type DecisionRecord,
  type MilestoneRecord,
  type RequirementRecord,
} from './writers';
import { inScope, toTasks, type PassScope } from './rows/task-reads';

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

/** The backlogs with these ids in id order, in one statement; none for an empty list. */
export async function backlogsOf(manager: EntityManager, ids: readonly number[]): Promise<BacklogRecord[]> {
  if (ids.length === 0) return [];
  return (await manager.find(BacklogEntity, { where: { id: In([...ids]) }, order: { id: 'ASC' } })).map(toBacklog);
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

/** The milestones of the backlogs in scope in one statement, by backlog id, each list in number order as `milestones` gives it. */
export async function milestonesIn(manager: EntityManager, scope: PassScope): Promise<Map<number, MilestoneRecord[]>> {
  const found = new Map<number, MilestoneRecord[]>();
  if (scope !== 'all' && scope.length === 0) return found;
  const rows = await manager.find(MilestoneEntity, {
    where: { backlogId: inScope(scope) },
    order: { backlogId: 'ASC', number: 'ASC' },
  });
  for (const row of rows) found.set(row.backlogId, [...(found.get(row.backlogId) ?? []), toMilestone(row)]);
  return found;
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
  const rows = await manager
    .createQueryBuilder(RequirementEntity, 'requirement')
    .where('requirement.milestone_id IN (SELECT id FROM backlog_milestones WHERE backlog_id = :backlogId)', {
      backlogId,
    })
    .orderBy('requirement.id', 'ASC')
    .getMany();
  return rows.map(toRequirement);
}

/** The requirements of the backlogs in one statement, by backlog id, each list in the order `requirements` gives it. */
export async function requirementsOf(
  manager: EntityManager,
  backlogIds: readonly number[],
): Promise<Map<number, RequirementRecord[]>> {
  const found = new Map<number, RequirementRecord[]>(backlogIds.map((id) => [id, []]));
  if (backlogIds.length === 0) return found;
  const { entities, raw } = await manager
    .createQueryBuilder(RequirementEntity, 'requirement')
    .innerJoin(MilestoneEntity, 'milestone', 'milestone.id = requirement.milestoneId')
    .addSelect('milestone.backlogId', 'owner_id')
    .where('milestone.backlogId IN (:...backlogIds)', { backlogIds: [...backlogIds] })
    .orderBy('requirement.id', 'ASC')
    .getRawAndEntities<{ owner_id: number }>();
  entities.forEach((row, at) => found.get(raw[at].owner_id)?.push(toRequirement(row)));
  return found;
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

/** The backlog task a run belongs to: its run key, backlog id, slug and milestone number (null outside a milestone). */
export interface TaskOwner {
  runKey: string;
  backlogId: number;
  task: string;
  milestone: number | null;
}

/**
 * For each run key, the backlog task run it belongs to: its own, or its epic's. A key of no task is left out. It is
 * one statement over the key, parent, backlog, task and milestone columns, whatever the number of keys.
 */
export async function taskOwnersOf(manager: EntityManager, runKeys: string[]): Promise<Map<string, TaskOwner>> {
  const owners = new Map<string, TaskOwner>();
  if (runKeys.length === 0) return owners;
  const found = await rows<TaskOwner & { key: string }>(
    manager,
    `SELECT run.key AS "key", COALESCE(parent.key, run.key) AS "runKey", COALESCE(parent.backlog_id, run.backlog_id) AS "backlogId",
         COALESCE(parent.task_id, run.task_id) AS "task", milestone.number AS "milestone"
       FROM runs run
       LEFT JOIN runs parent ON parent.id = run.parent_run_id AND run.backlog_id IS NULL AND parent.backlog_id IS NOT NULL
       LEFT JOIN backlog_milestones milestone ON milestone.id = COALESCE(parent.milestone_id, run.milestone_id)
       WHERE run.key IN (:...runKeys) AND COALESCE(parent.backlog_id, run.backlog_id) IS NOT NULL`,
    { runKeys },
  );
  for (const { key, ...owner } of found) owners.set(key, owner);
  return owners;
}

/** The backlog, milestone and task slug of each run key that a task holds; other keys are left out. One statement. */
export async function labelsFor(manager: EntityManager, runKeys: string[]): Promise<Map<string, RunBacklog>> {
  const labels = new Map<string, RunBacklog>();
  if (runKeys.length === 0) return labels;
  const found = await rows<{
    key: string;
    name: string;
    milestone: number | null;
    task: string;
    fixesMain: string | null;
  }>(
    manager,
    `SELECT run.key AS "key", backlog.name AS "name", milestone.number AS "milestone", run.task_id AS "task",
         run.fixes_main AS "fixesMain"
       FROM runs run
       JOIN backlogs backlog ON backlog.id = run.backlog_id
       LEFT JOIN backlog_milestones milestone ON milestone.id = run.milestone_id
       WHERE run.key IN (:...runKeys)`,
    { runKeys },
  );
  for (const { key, name, milestone, task, fixesMain } of found) {
    labels.set(key, { name, milestone, task, ...(fixesMain === null ? {} : { fixesMain }) });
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

/** The decisions of a backlog from the one with this id on, oldest first, by the index on the backlog and the id. */
export async function decisionTail(
  manager: EntityManager,
  backlogId: number,
  firstDecisionId: number,
): Promise<DecisionRecord[]> {
  return manager.find(DecisionEntity, {
    where: { backlogId, id: MoreThanOrEqual(firstDecisionId) },
    order: { id: 'ASC' },
  });
}

/** The id of the newest decision of a backlog; null when it has none. One read by the index on the backlog and the id. */
export async function lastDecisionId(manager: EntityManager, backlogId: number): Promise<number | null> {
  const newest = await manager.findOne(DecisionEntity, {
    select: { id: true },
    where: { backlogId },
    order: { id: 'DESC' },
  });
  return newest?.id ?? null;
}

/** The newest events first. */
export async function events(manager: EntityManager, backlogId: number, limit: number): Promise<BacklogEventRecord[]> {
  const rows = await manager.find(BacklogEventEntity, { where: { backlogId }, order: { id: 'DESC' }, take: limit });
  return rows.map(toEvent);
}

/**
 * The newest change of the description of each of these tasks, by slug, read over the whole backlog with no window in
 * one statement; a task whose description never changed is left out.
 */
export async function lastDescriptionChanges(
  manager: EntityManager,
  backlogId: number,
  slugs: readonly string[],
): Promise<Map<string, BacklogEventRecord>> {
  const changes = new Map<string, BacklogEventRecord>();
  if (slugs.length === 0) return changes;
  const field = (name: string) => jsonText('latest.facts', name);
  const found = await manager
    .createQueryBuilder(BacklogEventEntity, 'event')
    .where(
      `event.id IN (SELECT MAX(latest.id) FROM backlog_events latest
         WHERE latest.backlog_id = :backlogId AND latest.kind = 'action' AND ${field('action')} = 'change task'
           AND ${field('task')} IN (:...slugs) AND ${field('before')} IS NOT NULL
         GROUP BY ${field('task')})`,
      { backlogId, slugs: [...slugs] },
    )
    .getMany();
  for (const row of found) {
    const record = toEvent(row);
    const slug = record.facts.task;
    if (typeof slug === 'string' && !changes.has(slug)) changes.set(slug, record);
  }
  return changes;
}

/** Whether the backlog has an event with this key. */
export async function hasEvent(manager: EntityManager, backlogId: number, key: string): Promise<boolean> {
  return (await manager.count(BacklogEventEntity, { where: { backlogId, eventKey: key } })) > 0;
}

/** Which of the given event keys each backlog has stored, by backlog id, in one statement; none for an empty list. */
export async function knownEventKeys(
  manager: EntityManager,
  pairs: readonly { backlogId: number; key: string }[],
): Promise<Map<number, Set<string>>> {
  const known = new Map<number, Set<string>>();
  if (pairs.length === 0) return known;
  const wanted = new Set(pairs.map(({ backlogId, key }) => `${backlogId}\n${key}`));
  const stored = await manager.find(BacklogEventEntity, {
    select: { backlogId: true, eventKey: true },
    where: { backlogId: In(pairs.map((pair) => pair.backlogId)), eventKey: In(pairs.map((pair) => pair.key)) },
  });
  for (const { backlogId, eventKey } of stored) {
    if (!wanted.has(`${backlogId}\n${eventKey}`)) continue;
    known.set(backlogId, (known.get(backlogId) ?? new Set<string>()).add(eventKey));
  }
  return known;
}

/** The newest main event (`main-red` or `main-green`) of each repository of each backlog, in one statement. */
export function latestMainEvents(manager: EntityManager): Promise<LatestMainEvent[]> {
  const repository = jsonText('event.facts', 'repository');
  return rows<LatestMainEvent>(
    manager,
    `SELECT latest."backlogId", latest."repository", latest."kind"
       FROM (
         SELECT DISTINCT ON (event.backlog_id, ${repository})
             event.backlog_id AS "backlogId", ${repository} AS "repository", event.kind AS "kind", event.id AS id
           FROM backlog_events event
           WHERE event.kind IN ('main-red', 'main-green') AND ${repository} IS NOT NULL
           ORDER BY event.backlog_id, ${repository}, event.id DESC) latest
       ORDER BY latest."backlogId", latest.id`,
  );
}

/**
 * When the latest task of each backlog merged, in one statement and one seek for each backlog and each part: its top-level
 * runs that merged, in a milestone or not, as the status a task shows tells it. The tasks that kept the status merged are
 * found by the index of the last merges, the tasks still open, whose run's own outcome tells, by the index of the open
 * tasks, so the settled history is not read. A backlog with no merged task gives no entry.
 */
export function lastMerges(manager: EntityManager): Promise<LastMerge[]> {
  return rows<LastMerge>(
    manager,
    `SELECT backlog.id AS "backlogId", latest.done_at AS "doneAt" FROM backlogs backlog
       CROSS JOIN LATERAL (
         SELECT merges.done_at FROM (
           (SELECT run.done_at FROM runs run
             WHERE run.backlog_id = backlog.id AND run.task_status = 'merged' AND run.parent_run_id IS NULL
               AND run.done_at IS NOT NULL ORDER BY run.done_at DESC LIMIT 1)
           UNION ALL
           (SELECT MAX(open.done_at) AS done_at FROM (
             SELECT run.done_at FROM runs run
             WHERE run.backlog_id = backlog.id AND (run.task_status IS NULL OR run.task_status NOT IN ('merged', 'skipped'))
               AND run.parent_run_id IS NULL AND run.done_at IS NOT NULL AND ${mergedRunSql('run')}
             OFFSET 0) open)
         ) merges WHERE merges.done_at IS NOT NULL ORDER BY merges.done_at DESC LIMIT 1) latest
       ORDER BY backlog.id`,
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

/** Backlog tasks on the whole server that hold a place: their run, or a subtask of their run, has a step going (`stepRuns`). */
export function heldPlaces(manager: EntityManager): Promise<number> {
  return manager
    .createQueryBuilder(RunEntity, 'run')
    .where('run.backlogId IS NOT NULL')
    .andWhere(
      `run.id IN (
         SELECT going.id FROM runs going WHERE ${stepRunsSql('going')}
         UNION SELECT going.parent_run_id FROM runs going WHERE going.parent_run_id IS NOT NULL AND ${stepRunsSql('going')})`,
    )
    .getCount();
}
