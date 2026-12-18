/** The one place that reads a driver's error, in its PostgreSQL form. */

const UNIQUE_VIOLATION = '23505';
/** serialization_failure, deadlock_detected and lock_not_available. */
const WRITE_CONFLICTS: readonly string[] = ['40001', '40P01', '55P03'];

/** The SQLSTATE code of an error: TypeORM's QueryFailedError carries the driver's error as `driverError`. */
function codeOf(error: unknown): string | undefined {
  const candidate = error as { code?: unknown; driverError?: { code?: unknown } } | null;
  const code = candidate?.driverError?.code ?? candidate?.code;
  return typeof code === 'string' ? code : undefined;
}

/** The write broke a unique index. */
export function isUniqueViolation(error: unknown): boolean {
  return codeOf(error) === UNIQUE_VIOLATION;
}

/** The write lost to another writer and may go again on the row as it is now. */
export function isWriteConflict(error: unknown): boolean {
  const code = codeOf(error);
  return code !== undefined && WRITE_CONFLICTS.includes(code);
}

/** The name of the constraint a unique violation broke, as the driver reports it. */
export function uniqueConstraintOf(error: unknown): string | undefined {
  const candidate = error as { constraint?: unknown; driverError?: { constraint?: unknown } } | null;
  const name = candidate?.driverError?.constraint ?? candidate?.constraint;
  return typeof name === 'string' ? name : undefined;
}
