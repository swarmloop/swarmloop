import { EventSubscriber } from 'typeorm';
import type { EntityManager, EntitySubscriberInterface } from 'typeorm';
import type { LiveChange } from '../../live/change';
import { RunEntity } from '../entities';
import { KEPT_RUN_FIELDS } from './run.entity';

/** The value of a column as the copy read it: an object column by its JSON, so a change inside it shows. */
function snapshotOf(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
}

/** What a copy read of one column: the snapshot it compares by, and the value itself. */
interface ColumnRead {
  snapshot: unknown;
  value: unknown;
}

/** What each copy of a run read, by copy. A spread or a new copy has no record. */
const reads = new WeakMap<RunEntity, Map<string, ColumnRead>>();

function record(run: RunEntity, row: Partial<RunEntity>): void {
  const entries = Object.entries(row).map(([column, value]): [string, ColumnRead] => [
    column,
    {
      snapshot: snapshotOf(value),
      value: typeof value === 'object' && value !== null ? structuredClone(value) : value,
    },
  ]);
  reads.set(run, new Map(entries));
}

/** Keeps what every loaded run copy read, in this one place, so a write can set only what its writer changed. */
@EventSubscriber()
export class RunReadSubscriber implements EntitySubscriberInterface<RunEntity> {
  listenTo(): typeof RunEntity {
    return RunEntity;
  }

  afterLoad(entity: RunEntity): void {
    record(entity, entity);
  }
}

/** True when the copy was loaded from the row, false for a copy that is not stored yet. */
export function wasRead(run: RunEntity): boolean {
  return reads.has(run);
}

const KEPT_COLUMNS: ReadonlySet<string> = new Set(KEPT_RUN_FIELDS);

/**
 * The columns of the copy, except its id and the kept figures, whose value differs from what the copy read.
 * The kept figures belong to their writers: a write of a copy never takes or compares one.
 * A copy that was never read has no such value: all its columns are returned.
 */
export function changedColumns(run: RunEntity): Partial<RunEntity> {
  const read = reads.get(run);
  const { id: _id, ...columns } = run;
  const changed = Object.entries(columns).filter(
    ([column, value]) =>
      !KEPT_COLUMNS.has(column) && (!read || read.get(column)?.snapshot !== snapshotOf(value)),
  );
  return Object.fromEntries(changed);
}

/** The value of a column as the copy read it, whatever the copy holds now. */
export function readValue(run: RunEntity, column: string): unknown {
  return reads.get(run)?.get(column)?.value;
}

/** Makes the copy the stored row, and what it read the stored row too. */
export function adoptRow(run: RunEntity, stored: RunEntity): void {
  Object.assign(run, stored);
  record(run, stored);
}

/** The row a change of a run carries, as the writer stored it; undefined for a change that carries none. */
export function storedRowOf(change: LiveChange): RunEntity | undefined {
  // Only RunRepository tells of a run's row, and it gives its own entity: the live layer cannot name the type.
  return change.kind === 'run' ? (change.row as RunEntity | undefined) : undefined;
}

/** The run entity of a stored row, with each column read as the driver reads it (JSON columns parsed, dates as text). */
export function runOf(manager: EntityManager, record: Record<string, unknown>): RunEntity {
  const metadata = manager.connection.getMetadata(RunEntity);
  const run = metadata.create(manager.queryRunner) as RunEntity;
  for (const column of metadata.columns) {
    column.setEntityValue(run, manager.connection.driver.prepareHydratedValue(record[column.databaseName], column));
  }
  return run;
}
