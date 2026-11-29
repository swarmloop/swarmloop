import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A pipeline visit that ended with no CI before the visit code existed carries no code, so a part that ended that way
 * reads as a part with CI. This gives the last pipeline visit of every run the code NO_CI when the run's latest
 * pipeline log starts with one of the two signs the old read used. It is the only place that still reads that text,
 * and only for rows stored before the code existed. A visit that has a code keeps it, so a second run changes nothing.
 */
const NO_CI_CODE = 'NO_CI';
/** The log of a pipeline that found no merge request pipeline, and the words of a skipped end with no CI. */
const NO_CI_SIGNS = ['result: none', 'CI skipped: no CI on'];
/** Space, tab, carriage return and line feed: what may stand before the sign. */
const LEADING = ' \t\r\n';

export class NoCiVisitCode1798300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    const sign = NO_CI_SIGNS.map(() => `substr(TRIM(d.body, ?), 1, ?) = ?`).join(' OR ');
    const params = NO_CI_SIGNS.flatMap((words) => [LEADING, words.length, words]);
    await queryRunner.query(
      `UPDATE step_stats SET reason_code = ?
       WHERE reason_code IS NULL
         AND id IN (SELECT MAX(s.id) FROM step_stats s WHERE s.step = 'pipeline' GROUP BY s.run_id)
         AND run_id IN (
           SELECT d.run_id FROM documents d
           WHERE d.kind = 'pipeline_log'
             AND d.id = (SELECT MAX(l.id) FROM documents l WHERE l.run_id = d.run_id AND l.kind = 'pipeline_log')
             AND (${sign})
         )`,
      [NO_CI_CODE, ...params],
    );
  }

  async down(): Promise<void> {
    // A code set here cannot be told apart from one a step stored, so nothing is removed.
  }
}
