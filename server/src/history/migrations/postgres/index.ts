import type { MigrationInterface } from 'typeorm';
import { sqliteMove } from '../../sqlite-move/move-migration';
import { InitialSchema1800600000000 } from './1800600000000-initial-schema';
import { ForeignKeys1800600000002 } from './1800600000002-foreign-keys';
import { RunEta1800700000000 } from './1800700000000-run-eta';
import { BacklogChangeTimes1800800000000 } from './1800800000000-backlog-change-times';

type MigrationClass = new () => MigrationInterface;

/** The PostgreSQL migrations in run order. Later migrations are only appended. */
export function postgresMigrations(root: string): MigrationClass[] {
  return [
    InitialSchema1800600000000,
    sqliteMove(root),
    ForeignKeys1800600000002,
    RunEta1800700000000,
    BacklogChangeTimes1800800000000,
  ];
}
