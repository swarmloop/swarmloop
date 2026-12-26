import type { MigrationInterface, QueryRunner } from 'typeorm';
import { plannedRunSql } from '../../runs/run-state-sql';

const BEHAVIOR_LINE =
  '- Behavior stays as today unless `Behavior change` says so (routes and payloads, settings and defaults, data and schema, texts people and agents see, the UI).';
const MIGRATIONS_LINE =
  '- Data changes are additive migrations; existing tests keep their names, and assertions change only where the brief says so.';
const DEPENDENCY_LINE =
  '- No new dependency unless the brief names it; a small diff, no drive-by edits or renames outside the scope.';
const TIMEOUT_LINE = '- Never raise a timeout, a retry count or a poll limit to make a test pass: find the cause.';
const OWN_RULES_LINE = "- Follow the project's own rules (`AGENTS.md`, its skills, its manifest).";
const SUMMARY_LINE =
  "- In the summary, each `Check` item says `enforced by job <name>` or `checked by reading <file>`, never that a command passed; an item with neither is the summary's first line as `unmet: <item> - <reason>`.";

/** The test line of the block as the backlog planner wrote it since agent-runs-each-test-once. */
const TEST_LINE =
  "- Run the tests of the changed files before handing over; CI on the branch is the judge; every check, test or lint rule the brief adds goes into the project's CI in the same change.";
/** The test line of the block as the backlog planner wrote it before agent-runs-each-test-once. */
const OLDER_TEST_LINE =
  "- Run the tests, builds and linters for the change before handing over; CI on the branch runs them again and is the judge; every check, test or lint rule the brief adds goes into the project's CI in the same change.";

/** The general `Rules` block of a brief, heading and lines word for word, with the blank line that follows it. */
function rulesBlock(testLine: string): string {
  const lines = [BEHAVIOR_LINE, MIGRATIONS_LINE, testLine, DEPENDENCY_LINE, TIMEOUT_LINE, OWN_RULES_LINE, SUMMARY_LINE];
  return `## Rules\n\n${lines.join('\n')}\n\n`;
}

/**
 * Briefs carry no general rules, which hold for every task through the skills, so the `Rules` block the backlog planner
 * copied into every brief goes from the briefs of tasks not started. A started run keeps the brief it was given.
 */
export class BriefRulesBlock1802600000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const testLine of [TEST_LINE, OLDER_TEST_LINE]) {
      await queryRunner.query(
        `UPDATE runs SET prompt = replace(prompt, $1, '') WHERE ${plannedRunSql('runs')} AND strpos(prompt, $1) > 0`,
        [rulesBlock(testLine)],
      );
    }
  }

  async down(): Promise<void> {
    // The removed text is not restored: the skills carry these rules now.
  }
}
