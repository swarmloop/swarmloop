import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../../config/env/env';
import { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { CheckCommandRepository } from '../../../history/commands/check-command.repository';
import { repositoryDatabase } from '../../../history/repository.spec-helpers';
import { RunRepository } from '../../../history/runs/run.repository';
import { meterDatabase } from '../../database-meter.spec-helpers';
import { git, removeCopyRoot, repoTemplate } from '../../../testing/git-fixture';
import { CheckNames } from './check-names';

/** A repository whose committed project file names two checks: Lint and Test. */
const demo = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  writeFileSync(
    join(clone, '.swarmloop.json'),
    JSON.stringify({
      version: 1,
      image: 'node:22',
      checks: [
        { name: 'Lint', run: 'npm run lint' },
        { name: 'Test', run: 'npm test' },
      ],
    }),
  );
  git(clone, ['add', '.swarmloop.json']);
  git(clone, ['commit', '-m', 'checks']);
});

async function fixture() {
  const db = await repositoryDatabase();
  const root = mkdtempSync(join(tmpdir(), 'swarmloop-check-names-'));
  const { clone } = demo(root, 'demo');
  const checkouts = db.app.get(CheckoutRepository);
  await checkouts.saveCheckout('demo', clone, 'https://example.com/demo.git');
  await checkouts.saveCheckout('gone', join(root, 'missing'));
  const run = await db.app.get(RunRepository).begin('run-1', 'checks');
  const commands = db.app.get(CheckCommandRepository);
  const add = (command: string, name: string | null, repo: string) =>
    commands.add({ runId: run.id, attemptId: 'attempt-1', repo, command, commandIndex: 0, name });
  const names = new CheckNames(commands, checkouts, db.app.get(AppConfig));
  return { db, root, add, names };
}

describe('CheckNames', () => {
  it('sums the commands that now name one check under that check name', async () => {
    const { db, root, add, names } = await fixture();
    try {
      await add('npm run lint', 'Lint', 'demo');
      await add('eslint .', 'Lint', 'demo');
      await add('npm test', 'Test', 'demo');

      expect(
        await names.rename([
          { name: 'npm run lint', count: 2 },
          { name: 'eslint .', count: 1 },
          { name: 'npm test', count: 4 },
        ]),
      ).toEqual([
        { name: 'Test', count: 4 },
        { name: 'Lint', count: 3 },
      ]);
    } finally {
      await db.close();
      await removeCopyRoot(root);
    }
  });

  it('keeps the own text of a command no current check runs, and of one with no stored name', async () => {
    const { db, root, add, names } = await fixture();
    try {
      await add('make old', 'Retired', 'demo');
      await add('bare', null, 'demo');

      expect(
        await names.rename([
          { name: 'make old', count: 1 },
          { name: 'bare', count: 2 },
        ]),
      ).toEqual([
        { name: 'bare', count: 2 },
        { name: 'make old', count: 1 },
      ]);
    } finally {
      await db.close();
      await removeCopyRoot(root);
    }
  });

  it('keeps the own text of a command whose repository cannot be read or has no checkout', async () => {
    const { db, root, add, names } = await fixture();
    try {
      await add('npm test', 'Test', 'gone');
      await add('npm run lint', 'Lint', 'nowhere');

      expect(
        await names.rename([
          { name: 'npm test', count: 1 },
          { name: 'npm run lint', count: 1 },
        ]),
      ).toEqual([
        { name: 'npm run lint', count: 1 },
        { name: 'npm test', count: 1 },
      ]);
    } finally {
      await db.close();
      await removeCopyRoot(root);
    }
  });

  it('sends no query for no command, and two for any', async () => {
    const { db, root, add, names } = await fixture();
    try {
      await add('npm test', 'Test', 'demo');
      const meter = meterDatabase(db.app.get(DataSource));

      expect((await meter.measure(() => names.rename([]))).statements).toBe(0);
      expect((await meter.measure(() => names.rename([{ name: 'npm test', count: 1 }]))).statements).toBe(2);
    } finally {
      await db.close();
      await removeCopyRoot(root);
    }
  });
});
