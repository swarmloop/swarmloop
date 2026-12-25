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

/** The slugs of the tasks each of the runs depends on, by run id: the dependency rows, not the unresolved refs. */
export async function dependencySlugs(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
): Promise<Map<number, string[]>> {
  return slugsOf(manager, rows, await dependencies(manager).dependenciesOf(rows.map((row) => row.id)));
}

/** The slugs of the tasks each of the runs depends on through an edge the file chain made, by run id. */
async function chainedSlugs(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
): Promise<Map<number, string[]>> {
  return slugsOf(manager, rows, await dependencies(manager).chainedOf(rows.map((row) => row.id)));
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

/** The task slug of each run id in `links`, looked up among `rows` and then in the store. */
async function slugsOf(
  manager: EntityManager,
  rows: Pick<RunEntity, 'id' | 'taskId'>[],
  links: Map<number, number[]>,
): Promise<Map<number, string[]>> {
  return slugsIn(rows, links, await slugIndex(manager, rows, [...links.values()].flat()));
}

/** The tasks the run rows hold, each with the slugs of the tasks it depends on. */
export async function toTasks(manager: EntityManager, rows: RunEntity[]): Promise<BacklogTaskRecord[]> {
  const slugs = await dependencySlugs(manager, rows);
  const chained = await chainedSlugs(manager, rows);
  return rows.map((row) => toTask(row, slugs.get(row.id) ?? [], chained.get(row.id) ?? []));
}

/**
 * The tasks of a backlog in plan order, and the run row of each started task by its run key: its runs with a backlog.
 * `only` narrows them to some slugs or some milestones.
 */
export async function taskRunsOn(
  manager: EntityManager,
  backlogId: number,
  only: Pick<FindOptionsWhere<RunEntity>, 'id' | 'taskId' | 'milestoneId'> = {},
): Promise<{ tasks: BacklogTaskRecord[]; runs: Map<string, RunEntity> }> {
  const rows = await manager.find(RunEntity, {
    select: TASK_RUN_COLUMNS,
    where: { backlogId, ...only },
    order: { position: 'ASC', id: 'ASC' },
  });
  const tasks = await toTasks(manager, rows);
  const runs = new Map(
    tasks.flatMap((task, index) => (task.runKey === null ? [] : [[task.runKey, rows[index]] as const])),
  );
  return { tasks, runs };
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
 * The tasks of the backlogs in scope in backlog and plan order, each with the slugs of the tasks it depends on and
 * those the file chain made it depend on, and the run row of each in the same order. The dependency rows of all of
 * them are one read.
 */
export async function passTasks(
  manager: EntityManager,
  scope: PassScope,
): Promise<{ tasks: BacklogTaskRecord[]; rows: RunEntity[] }> {
  if (scope !== 'all' && scope.length === 0) return { tasks: [], rows: [] };
  const rows = await manager.find(RunEntity, {
    select: TASK_RUN_COLUMNS,
    where: { backlogId: inScope(scope) },
    order: { backlogId: 'ASC', position: 'ASC', id: 'ASC' },
  });
  const edgeQuery = manager
    .createQueryBuilder(RunDependencyEntity, 'dependency')
    .innerJoin(RunEntity, 'run', 'run.id = dependency.runId')
    .orderBy('dependency.dependsOnRunId', 'ASC');
  const edges = await (
    scope === 'all'
      ? edgeQuery.where('run.backlogId IS NOT NULL')
      : edgeQuery.where('run.backlogId IN (:...scope)', { scope: [...scope] })
  ).getMany();
  const links = new Map<number, number[]>();
  const chained = new Map<number, number[]>();
  for (const edge of edges) {
    links.set(edge.runId, [...(links.get(edge.runId) ?? []), edge.dependsOnRunId]);
    if (edge.chained) chained.set(edge.runId, [...(chained.get(edge.runId) ?? []), edge.dependsOnRunId]);
  }
  const slugs = await slugIndex(
    manager,
    rows,
    edges.map((edge) => edge.dependsOnRunId),
  );
  const depends = slugsIn(rows, links, slugs);
  const chain = slugsIn(rows, chained, slugs);
  return { tasks: rows.map((row) => toTask(row, depends.get(row.id) ?? [], chain.get(row.id) ?? [])), rows };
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
