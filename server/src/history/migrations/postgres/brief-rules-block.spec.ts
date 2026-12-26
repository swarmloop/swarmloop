import { DataSource } from 'typeorm';
import { seedBacklog, startRun, task, withBacklogs } from '../../backlog/backlog.repository.spec-helpers';
import { BriefRulesBlock1802600000000 } from './1802600000000-brief-rules-block';

const NEW_TEST_LINE =
  "- Run the tests of the changed files before handing over; CI on the branch is the judge; every check, test or lint rule the brief adds goes into the project's CI in the same change.";
const OLD_TEST_LINE =
  "- Run the tests, builds and linters for the change before handing over; CI on the branch runs them again and is the judge; every check, test or lint rule the brief adds goes into the project's CI in the same change.";

function rules(testLine: string): string {
  return [
    '## Rules',
    '',
    '- Behavior stays as today unless `Behavior change` says so (routes and payloads, settings and defaults, data and schema, texts people and agents see, the UI).',
    '- Data changes are additive migrations; existing tests keep their names, and assertions change only where the brief says so.',
    testLine,
    '- No new dependency unless the brief names it; a small diff, no drive-by edits or renames outside the scope.',
    '- Never raise a timeout, a retry count or a poll limit to make a test pass: find the cause.',
    "- Follow the project's own rules (`AGENTS.md`, its skills, its manifest).",
    "- In the summary, each `Check` item says `enforced by job <name>` or `checked by reading <file>`, never that a command passed; an item with neither is the summary's first line as `unmet: <item> - <reason>`.",
    '',
    '',
  ].join('\n');
}

const brief = (first: string, block: string) => `${first}\n\n${block}## Carries out\n\nThe rule.\n`;

describe('BriefRulesBlock1802600000000', () => {
  it('removes the general Rules block from the brief of a run not started, in either wording, and does so again on a second run', () =>
    withBacklogs(async (backlogs, db) => {
      const backlog = (await seedBacklog(backlogs)).id as number;
      const prompts = {
        'old-1': brief('Give the old thing.', rules(OLD_TEST_LINE)),
        'new-1': brief('Give the new thing.', rules(NEW_TEST_LINE)),
        'started-1': brief('Give the started thing.', rules(NEW_TEST_LINE)),
        'plain-1': brief('Give the plain thing.', ''),
      };
      let position = 1;
      for (const [key, description] of Object.entries(prompts)) {
        await backlogs.saveTask(
          task(backlog, key.replace('-1', ''), { depends: [], position: position++, description }),
        );
      }
      await startRun(db, 'started-1');
      const data = db.app.get(DataSource);
      const read = () => data.query<{ key: string; prompt: string }[]>('SELECT key, prompt FROM runs ORDER BY key');

      expect(await read()).toEqual([
        { key: 'new-1', prompt: prompts['new-1'] },
        { key: 'old-1', prompt: prompts['old-1'] },
        { key: 'plain-1', prompt: prompts['plain-1'] },
        { key: 'started-1', prompt: prompts['started-1'] },
      ]);

      for (let round = 0; round < 2; round++) {
        const runner = data.createQueryRunner();
        await new BriefRulesBlock1802600000000().up(runner);
        await runner.release();
        expect(await read()).toEqual([
          { key: 'new-1', prompt: brief('Give the new thing.', '') },
          { key: 'old-1', prompt: brief('Give the old thing.', '') },
          { key: 'plain-1', prompt: prompts['plain-1'] },
          { key: 'started-1', prompt: prompts['started-1'] },
        ]);
      }
    }));
});
