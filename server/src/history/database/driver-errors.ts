/** The one place that reads a driver's error, in its SQLite form. */

/** The write broke a unique index. */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/** The write lost to another writer and may go again on the row as it is now. */
export function isWriteConflict(error: unknown): boolean {
  return String(error).includes('database is locked');
}
