import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A document has an author field of its own. A later instruction kept its author in the `path` column; this moves
 * each of those authors to the new field and clears `path` there. Other documents are left as they are.
 */
export class DocumentAuthor1799200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const existing = (await queryRunner.query(`PRAGMA table_info("documents")`)) as { name: string }[];
    if (!existing.some((column) => column.name === 'author')) {
      await queryRunner.query(`ALTER TABLE "documents" ADD COLUMN "author" text`);
    }
    await queryRunner.query(
      `UPDATE "documents" SET "author" = "path", "path" = '' WHERE "kind" LIKE 'instructions:%' AND "path" <> ''`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "documents" SET "path" = "author" WHERE "kind" LIKE 'instructions:%' AND "author" IS NOT NULL`,
    );
    await queryRunner.query(`ALTER TABLE "documents" DROP COLUMN "author"`);
  }
}
