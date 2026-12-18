import type { MigrationInterface, QueryRunner } from 'typeorm';

interface ForeignKey {
  table: string;
  column: string;
  references: { table: string; column: string };
  onDelete: 'CASCADE' | 'SET NULL' | 'NO ACTION';
}

/** The last SQLite schema declares no foreign key, so none is listed. A listed key is added NOT VALID. */
const FOREIGN_KEYS: ForeignKey[] = [];

function constraintName(key: ForeignKey): string {
  return `FK_${key.table}_${key.column}`;
}

/** Adds every foreign key of the SQLite schema, with its ON DELETE, as NOT VALID: old rows are kept and every new row is checked. */
export class ForeignKeys1800600000002 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const key of FOREIGN_KEYS) {
      await queryRunner.query(
        `ALTER TABLE "${key.table}" ADD CONSTRAINT "${constraintName(key)}" FOREIGN KEY ("${key.column}") ` +
          `REFERENCES "${key.references.table}" ("${key.references.column}") ON DELETE ${key.onDelete} NOT VALID`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const key of FOREIGN_KEYS) {
      await queryRunner.query(`ALTER TABLE "${key.table}" DROP CONSTRAINT "${constraintName(key)}"`);
    }
  }
}
