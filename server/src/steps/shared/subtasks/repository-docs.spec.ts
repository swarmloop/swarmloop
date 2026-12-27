import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import { git, repoTemplate } from '../../../testing/git-fixture';
import { RepositoryDocs } from './repository-docs';

const DOCS: Record<string, string[] | null> = {
  web: ['docs/', 'README.md'],
  api: ['architecture/', 'README.md'],
  bare: null,
};

const withConfig = repoTemplate(({ clone, name }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  const docs = DOCS[name];
  writeFileSync(
    join(clone, '.swarmloop.json'),
    JSON.stringify({ version: 1, image: 'node:22', ...(docs ? { docs } : {}) }),
  );
  git(clone, ['add', '.swarmloop.json']);
  git(clone, ['commit', '-m', 'init']);
});

describe('RepositoryDocs', () => {
  let base: string;
  let docs: RepositoryDocs;
  let repos: string | null;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'swarmloop-docs-'));
    repos = null;
    docs = new RepositoryDocs(
      new AppConfig(testEnv({ SWARMLOOP_ROOT: base, CHECKOUTS_ROOT: join(base, 'checkouts') })),
      { latestBody: async () => repos } as unknown as DocumentRepository,
    );
    for (const name of Object.keys(DOCS)) withConfig(join(base, 'checkouts'), name);
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('gives the docs list that origin/main commits', async () => {
    await expect(docs.of(['web'])).resolves.toEqual(new Map([['web', ['docs/', 'README.md']]]));
  });

  it('gives one docs list per repository of two', async () => {
    await expect(docs.of(['web', 'api'])).resolves.toEqual(
      new Map([
        ['web', ['docs/', 'README.md']],
        ['api', ['architecture/', 'README.md']],
      ]),
    );
  });

  it('gives an empty list for a config without docs and for a missing checkout', async () => {
    await expect(docs.of(['bare', 'missing'])).resolves.toEqual(
      new Map([
        ['bare', []],
        ['missing', []],
      ]),
    );
  });

  it('warns that a config without docs gives no list, and not for one with docs', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await docs.of(['web']);
      expect(warn).not.toHaveBeenCalled();
      await docs.of(['bare']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('bare docs list not read: its committed config has no docs list'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('reads the repositories of a run, and gives an empty map without a repos document', async () => {
    await expect(docs.ofRun('run-1')).resolves.toEqual(new Map());
    repos = 'web\napi\n';
    await expect(docs.ofRun('run-1')).resolves.toEqual(
      new Map([
        ['web', ['docs/', 'README.md']],
        ['api', ['architecture/', 'README.md']],
      ]),
    );
  });
});
