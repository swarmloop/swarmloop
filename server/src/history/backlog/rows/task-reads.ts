import type { EntityManager, FindOptionsWhere } from 'typeorm';
import { In, IsNull, Not, Raw } from 'typeorm';
import { RunEntity } from '../../entities';
import { RunDependencyEntity } from '../../runs/dependencies/run-dependency.entity';
import { RunDependencyRepository } from '../../runs/dependencies/run-dependency.repository';
import { listedRuns, type ListedRun } from '../../runs/reads/listed-runs';
import { toTask, type BacklogTaskRecord } from '../task-rows';
import { TASK_RUN_COLUMNS } from './task-run-columns';

export function dependencies(manager: EntityManager): RunDependencyRepository {
  return new RunDependencyRepository(manager.getRepository(RunDependencyEntity));
}

/** The task slug of each run id in `ids`, looked up among `rows` and then in the store. */
async function slugIndex(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
  ids: Iterable<number>,
): Promise<Map<number, string>> {
  const slugs = new Map(rows.map((row) => [row.id, row.taskId as string]));
  const unknown = [...new Set(ids)].filter((id) => !slugs.has(id));
  if (unknown.length > 0) {
    for (const row of await manager.find(RunEntity, { select: { id: true, taskId: true }, where: { id: In(unknown) } }))
      slugs.set(row.id, row.taskId as string);
  }
  return slugs;
}

/** The slugs of the runs each of `rows` has in `links`, in the order of the links. */
function slugsIn(
  rows: Pick<RunEntity, 'id'>[],
  links: Map<number, number[]>,
  slugs: Map<number, string>,
): Map<number, string[]> {
  return new Map(rows.map((row) => [row.id, (links.get(row.id) ?? []).flatMap((id) => slugs.get(id) ?? [])]));
}

/**
 * The dependency rows that name the run rows, in one statement: the rows they wait for and, with `withDependents`,
 * the rows that wait for them too.
 */
async function edgesNaming(
  manager: EntityManager,
  rows: readonly RunEntity[],
  withDependents: boolean,
): Promise<RunDependencyEntity[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  return manager
    .createQueryBuilder(RunDependencyEntity, 'dependency')
    .where(
      withDependents
        ? 'dependency.runId IN (:...ids) OR dependency.dependsOnRunId IN (:...ids)'
        : 'dependency.runId IN (:...ids)',
      { ids },
    )
    .orderBy('dependency.dependsOnRunId', 'ASC')
    .addOrderBy('dependency.runId', 'ASC')
    .getMany();
}

/**
 * The tasks of the run rows, each with the slugs of the tasks it depends on and those the file chain made it depend
 * on, from the dependency rows that name them. The slugs of the tasks outside the rows are looked up by one more read,
 * only when there are any.
 */
async function tasksWithEdges(
  manager: EntityManager,
  rows: RunEntity[],
  edges: readonly RunDependencyEntity[],
): Promise<BacklogTaskRecord[]> {
  const held = new Set(rows.map((row) => row.id));
  const links = new Map<number, number[]>();
  const chained = new Map<number, number[]>();
  for (const edge of edges.filter((one) => held.has(one.runId))) {
    links.set(edge.runId, [...(links.get(edge.runId) ?? []), edge.dependsOnRunId]);
    if (edge.chained) chained.set(edge.runId, [...(chained.get(edge.runId) ?? []), edge.dependsOnRunId]);
  }
  const slugs = await slugIndex(manager, rows, [...links.values()].flat());
  const depends = slugsIn(rows, links, slugs);
  const chain = slugsIn(rows, chained, slugs);
  return rows.map((row) => toTask(row, depends.get(row.id) ?? [], chain.get(row.id) ?? []));
}

/** The runs that wait for each of the run rows, by run id, from the dependency rows that name them. */
function dependentsIn(rows: readonly RunEntity[], edges: readonly RunDependencyEntity[]): Map<number, number[]> {
  const held = new Set(rows.map((row) => row.id));
  const dependents = new Map<number, number[]>();
  for (const edge of edges.filter((one) => held.has(one.dependsOnRunId)))
    dependents.set(edge.dependsOnRunId, [...(dependents.get(edge.dependsOnRunId) ?? []), edge.runId]);
  return dependents;
}

/** The tasks the run rows hold, each with the slugs of the tasks it depends on. */
export async function toTasks(manager: EntityManager, rows: RunEntity[]): Promise<BacklogTaskRecord[]> {
  return tasksWithEdges(manager, rows, await edgesNaming(manager, rows, false));
}

/**
 * The tasks of a backlog in plan order, and the run row of each started task by its run key: its runs with a backlog.
 * `only` narrows them to some slugs or some milestones. With `withDependents`, the same statement that reads their
 * dependencies reads the runs that depend on them too, by run id.
 */
export async function taskRunsOn(
  manager: EntityManager,
  backlogId: number,
  only: Pick<FindOptionsWhere<RunEntity>, 'id' | 'taskId' | 'milestoneId'> = {},
  withDependents = false,
): Promise<{ tasks: BacklogTaskRecord[]; runs: Map<string, RunEntity>; dependents: Map<number, number[]> }> {
  const rows = await manager.find(RunEntity, {
    select: TASK_RUN_COLUMNS,
    where: { backlogId, ...only },
    order: { position: 'ASC', id: 'ASC' },
  });
  const edges = await edgesNaming(manager, rows, withDependents);
  const tasks = await tasksWithEdges(manager, rows, edges);
  const runs = new Map(
    tasks.flatMap((task, index) => (task.runKey === null ? [] : [[task.runKey, rows[index]] as const])),
  );
  return { tasks, runs, dependents: withDependents ? dependentsIn(rows, edges) : new Map<number, number[]>() };
}

/** The task of a backlog with this slug and its run row; null when the backlog holds none. */
export async function taskRunOn(
  manager: EntityManager,
  backlogId: number,
  slug: string,
): Promise<{ task: BacklogTaskRecord; run: RunEntity } | null> {
  const row = await manager.findOne(RunEntity, { select: TASK_RUN_COLUMNS, where: { backlogId, taskId: slug } });
  return row ? { task: (await toTasks(manager, [row]))[0], run: row } : null;
}

/** The tasks of a backlog in plan order: its runs with a backlog. */
export async function tasksOn(manager: EntityManager, backlogId: number): Promise<BacklogTaskRecord[]> {
  return (await taskRunsOn(manager, backlogId)).tasks;
}

/** The task of the run row with this id. */
export async function taskOf(manager: EntityManager, id: number): Promise<BacklogTaskRecord> {
  return (await toTasks(manager, [await manager.findOneByOrFail(RunEntity, { id })]))[0];
}

/** The backlogs a pass reads: all of them, or the ids of some. */
export type PassScope = 'all' | readonly number[];

/**
 * The condition on a run's or a milestone's backlog that a pass read carries: all backlogs, or the ones named. The
 * re-read after the merges names the backlogs it reads, so its statements never repeat a statement of the first read.
 */
export function inScope(scope: PassScope): FindOptionsWhere<RunEntity>['backlogId'] {
  return scope === 'all' ? Not(IsNull()) : In([...scope]);
}

/**
 * The tasks a pass needs, as a `where` of the run rows: those not merged or skipped, and the merged and skipped ones of
 * a milestone that is not accepted or of no milestone, which the pass counts for the requirements and the milestone's
 * work. A task of an accepted milestone is closed for good, so the history of a backlog is no part of the read.
 */
function openTasks(scope: PassScope): FindOptionsWhere<RunEntity>[] {
  const backlogId = inScope(scope);
  const closed = In(['merged', 'skipped']);
  return [
    { backlogId, taskStatus: Raw((status) => `(${status} IS NULL OR ${status} NOT IN ('merged', 'skipped'))`) },
    {
      backlogId,
      taskStatus: closed,
      milestoneId: Raw((id) => `${id} IN (SELECT id FROM backlog_milestones WHERE status <> 'accepted')`),
    },
    { backlogId, taskStatus: closed, milestoneId: IsNull() },
  ];
}

/**
 * The tasks of the backlogs in scope that a pass looks at, in backlog and plan order, each with the slugs of the tasks
 * it depends on and those the file chain made it depend on, and the run row of each in the same order. A task it names
 * as a dependency comes too, with its own row, so what it waits for is known. The tasks of accepted milestones are not
 * read, however many a backlog holds. The dependency rows of the tasks read are one read.
 */
export async function passTasks(
  manager: EntityManager,
  scope: PassScope,
): Promise<{ tasks: BacklogTaskRecord[]; rows: RunEntity[] }> {
  if (scope !== 'all' && scope.length === 0) return { tasks: [], rows: [] };
  const found = await manager.find(RunEntity, { select: TASK_RUN_COLUMNS, where: openTasks(scope) });
  const edges = await edgesNaming(manager, found, false);
  const held = new Set(found.map((row) => row.id));
  const named = [...new Set(edges.map((edge) => edge.dependsOnRunId))].filter((id) => !held.has(id));
  const dependencies =
    named.length === 0 ? [] : await manager.find(RunEntity, { select: TASK_RUN_COLUMNS, where: { id: In(named) } });
  const rows = [...found, ...dependencies].sort(
    (a, b) => (a.backlogId as number) - (b.backlogId as number) || (a.position ?? 0) - (b.position ?? 0) || a.id - b.id,
  );
  return { tasks: await tasksWithEdges(manager, rows, edges), rows };
}

/**
 * The runs, as a list reads them, of the given task keys in the backlogs in scope, and every part below them at any
 * depth, in one statement: the parts come from a recursive read that starts at those runs.
 */
export async function passRuns(
  manager: EntityManager,
  keys: readonly string[],
  scope: PassScope,
): Promise<ListedRun[]> {
  if (keys.length === 0) return [];
  const seeds = scope === 'all' ? 'seed.backlog_id IS NOT NULL' : 'seed.backlog_id IN (:...scope)';
  const below = Raw(
    (id) => `${id} IN (WITH RECURSIVE tree(id) AS (
      SELECT first.id FROM runs first JOIN runs seed ON seed.id = first.parent_run_id
        WHERE seed.key IN (:...keys) AND ${seeds}
      UNION ALL
      SELECT part.id FROM runs part JOIN tree ON part.parent_run_id = tree.id
    ) SELECT id FROM tree)`,
    scope === 'all' ? { keys: [...keys] } : { keys: [...keys], scope: [...scope] },
  );
  return listedRuns(manager.getRepository(RunEntity), [
    { key: In([...keys]), backlogId: inScope(scope) },
    { id: below },
  ]);
}
