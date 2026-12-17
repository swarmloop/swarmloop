import type { MigrationInterface } from 'typeorm';
import { InitialSchema1800600000000 } from './1800600000000-initial-schema';
import { ForeignKeys1800600000002 } from './1800600000002-foreign-keys';

type MigrationClass = new () => MigrationInterface;

/** The PostgreSQL migrations in run order. Later migrations are only appended. */
export function postgresMigrations(_root: string): MigrationClass[] {
  return [InitialSchema1800600000000, ForeignKeys1800600000002];
}
