import type { DataSource, EntityManager, ObjectLiteral, Repository } from 'typeorm';
import type { Clock } from '../../core/clock';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { RunEntity } from '../entities';
import { touchBacklog } from '../backlog/rows/change-times';
import { isWriteConflict } from '../database/driver-errors';
import { transaction } from '../database/transaction';
import { addOutcomeChange, OUTCOME_COLUMNS, type OutcomeColumns } from '../kept-figures/run-outcome';
import { inStatusChange, OPEN_ITEM_COLUMNS, STATE_READ_COLUMNS, stampEndedAt, stampWaitSince } from '../run-state';
import { adoptRow, changedColumns, readValue } from './run-read';
import { followRun, type StatusFacts } from '../step-status';

/**
 * Writes `changed` and `extra` to the row with this id, on the condition that each changed column still holds the
 * value `readOf` gives for it. A value is compared in its stored form, so null, a boolean and a JSON column match
 * the way the database holds them. Returns whether a row was written.
 */
export async function conditionalUpdate<T extends ObjectLiteral>(
  repository: Repository<T>,
  id: number,
  changed: Partial<T>,
  readOf: (column: string) => unknown,
  extra: Partial<T> = {},
): Promise<boolean> {
  const { metadata } = repository;
  const driver = repository.manager.connection.driver;
  const conditions = ['id = :id'];
  const parameters: Record<string, unknown> = { id };
  Object.keys(changed).forEach((property, index) => {
    const column = metadata.findColumnWithPropertyName(property);
    if (!column) {
      throw new SwarmloopError(`${metadata.name} has no column ${property}`);
    }
    conditions.push(`${column.databaseName} IS NOT DISTINCT FROM :read${index}`);
    parameters[`read${index}`] = driver.preparePersistentValue(readOf(property), column);
  });
  const result = await repository
    .createQueryBuilder()
    .update()
    .set({ ...changed, ...extra })
    .where(conditions.join(' AND '), parameters)
    .execute();
  return Boolean(result.affected);
}

/**
 * `conditionalUpdate` of a run row, which also adds the outcome figures in the same transaction when the write moves
 * the run's outcome: the columns that moved are what `readOf` gave for them.
 */
export async function conditionalRunUpdate(
  manager: EntityManager,
  run: RunEntity,
  changed: Partial<RunEntity>,
  readOf: (column: string) => unknown,
  extra: Partial<RunEntity> = {},
): Promise<boolean> {
  if (!(await conditionalUpdate(manager.getRepository(RunEntity), run.id, changed, readOf, extra))) return false;
  const moved = OUTCOME_COLUMNS.filter((column) => column in changed);
  if (moved.length > 0) {
    const before = Object.fromEntries(moved.map((column) => [column, readOf(column)])) as Partial<OutcomeColumns>;
    await addOutcomeChange(manager, run.id, before);
  }
  return true;
}

/** The try lost to another writer, as a conditional update does: it goes again. */
const LOST = Symbol('lost');
/** The try found the run's backlog paused: it wrote nothing. */
const REFUSED = Symbol('refused');

/** The run as a try stored it, whether anything changed, and the columns it wrote, the state the open items gave included. */
interface StoredChange {
  run: RunEntity;
  changed: boolean;
  columns: string[];
  /** The steps whose status row the write changed, told once the transaction committed. */
  steps: string[];
}

/** What a run change needs: the database, time, the open items of a run, the dashboard notice and the status tell. */
export interface RunChangeDeps {
  dataSource: DataSource;
  clock: Clock;
  openItems: { hold(manager: EntityManager, ref: { id: number }, row?: RunEntity): Promise<RunEntity | null> };
  notify: (key: string, columns: readonly string[], row: RunEntity) => void;
  tell: (key: string, steps: readonly string[]) => void;
}

type Admit = (manager: EntityManager, run: RunEntity) => Promise<boolean>;

/** Whether a write of these columns changes the run's status or its stored state: such a write is a status change. */
function changesStatus(columns: readonly string[]): boolean {
  return columns.some((column) => column === 'status' || (STATE_READ_COLUMNS as readonly string[]).includes(column));
}

/**
 * The write of `RunRepository.change`, with the state its open items give. Each try is one transaction: the read, the
 * conditional update and the state. A try that lost, or whose read another process wrote under, goes again on the row
 * as it is now. Quiet: no update time and no notice, and a run that is gone changes nothing. A try whose `admit`
 * refuses the run, read as it is in the transaction, writes nothing and gives null.
 */
export async function writeRunChange(
  deps: RunChangeDeps,
  key: string,
  apply: (run: RunEntity) => void,
  quiet: boolean,
  admit?: Admit,
): Promise<RunEntity | null> {
  const seen = { columns: [] as string[] };
  for (let tries = 0; tries < 3; tries++) {
    const done = await attempt(deps, key, apply, quiet, seen, admit).catch((error: unknown): typeof LOST => {
      if (isWriteConflict(error)) return LOST;
      throw error;
    });
    if (done === LOST) continue;
    if (done === REFUSED) return null;
    if (done?.changed && !quiet) deps.notify(key, seen.columns, done.run);
    if (done) deps.tell(key, done.steps);
    return done?.run ?? null;
  }
  throw new SwarmloopError(
    `${key}: ${seen.columns.join(', ')} changed under every one of three tries; nothing was written`,
  );
}

/** The facts a step's status follows, as the run row holds them before a write. */
function statusFactsOf(run: RunEntity): StatusFacts {
  return { status: run.status, currentStep: run.currentStep, activeAttempt: run.activeAttempt };
}

function attempt(
  deps: RunChangeDeps,
  key: string,
  apply: (run: RunEntity) => void,
  quiet: boolean,
  seen: { columns: string[] },
  admit?: Admit,
): Promise<StoredChange | typeof LOST | typeof REFUSED | null> {
  return transaction(deps.dataSource, async (manager) => {
    const gone = () => new SwarmloopError(`${key}: the run is gone; nothing was written`);
    const run = await manager.getRepository(RunEntity).findOne({ where: { key } });
    if (!run) {
      if (quiet) return null;
      throw gone();
    }
    if (admit && !(await admit(manager, run))) return REFUSED;
    const before = statusFactsOf(run);
    apply(run);
    stampWaitSince(run, deps.clock.iso());
    stampEndedAt(run, deps.clock.iso());
    const changed = changedColumns(run);
    seen.columns = Object.keys(changed);
    const store = () => storeChange(deps, manager, run, changed, quiet, seen.columns, gone, before);
    const stored = await (changesStatus(seen.columns) ? inStatusChange(key, store) : store());
    if (stored !== LOST && stored !== null) seen.columns = stored.columns;
    return stored;
  });
}

/**
 * The conditional update of the changed columns, the state the open items give and the stored row, in the transaction
 * that read the run. LOST when the update lost to another writer.
 */
async function storeChange(
  deps: RunChangeDeps,
  manager: EntityManager,
  run: RunEntity,
  changed: Partial<RunEntity>,
  quiet: boolean,
  columns: string[],
  gone: () => Error,
  before: StatusFacts,
): Promise<StoredChange | typeof LOST | null> {
  const updatedAt = deps.clock.iso();
  const extra = quiet ? {} : { updatedAt };
  if (columns.length > 0) {
    if (!(await conditionalRunUpdate(manager, run, changed, (column) => readValue(run, column), extra))) {
      return LOST;
    }
    if (!quiet) await touchBacklog(manager, run.backlogId, updatedAt);
  }
  const held = await deps.openItems.hold(manager, { id: run.id });
  if (columns.length === 0 && !held) return { run, changed: false, columns, steps: [] };
  // The state the open items give is written in the same transaction: it is part of what changed.
  const all = held ? [...new Set([...columns, ...OPEN_ITEM_COLUMNS])] : columns;
  const stored = await manager.getRepository(RunEntity).findOneBy({ id: run.id });
  if (!stored) {
    if (quiet) return null;
    throw gone();
  }
  adoptRow(run, stored);
  // The run's current step's row follows the stored state, in the same transaction.
  const steps = await followRun(manager, before, stored);
  return { run, changed: true, columns: all, steps };
}
