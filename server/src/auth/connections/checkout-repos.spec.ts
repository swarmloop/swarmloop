import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { DataSource } from 'typeorm';
import { meterDatabase } from '../../api/database-meter.spec-helpers';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { git } from '../../testing/git-fixture';
import { CheckoutRepos } from './checkout-repos';

describe('CheckoutRepos', () => {
  let base: string;
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    base = mkdtempSync(join(tmpdir(), 'swarmloop-checkout-repos-'));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  /** A folder whose git remote says another host: the repository comes from the stored origin, never from git. */
  function checkout(name: string, origin?: string): void {
    const path = join(base, 'checkouts', name);
    mkdirSync(path, { recursive: true });
    git(path, ['init', '-q']);
    git(path, ['remote', 'add', 'origin', 'https://decoy.example/other/folder.git']);
    if (origin !== undefined) {
      stored.set(name, origin);
    }
  }

  let now = 0;
  const clock = { now: () => now, iso: () => '' };
  const reader = (env: Record<string, unknown> = {}) =>
    new CheckoutRepos(
      {
        env: {
          SWARMLOOP_ROOT: base,
          CHECKOUTS_ROOT: join(base, 'checkouts'),
          SWARMLOOP_REPOS: [],
          GITHUB_BASE_URL: '',
          GITLAB_BASE_URL: '',
          ...env,
        },
      } as unknown as AppConfig,
      clock,
      {
        originsOf: async (names: string[]) =>
          new Map(names.flatMap((name) => (stored.has(name) ? [[name, stored.get(name)]] : []))),
      } as unknown as CheckoutRepository,
    );
  const repos = (env: Record<string, unknown> = {}) => reader(env).list();

  it('reads host, owner and name from https and ssh origins, with a nested GitLab group', async () => {
    checkout('a', 'https://github.com/acme/site.git');
    checkout('b', 'git@github.com:acme/api.git');
    checkout('c', 'https://gitlab.com/team/dev/tool.git');
    expect(await repos()).toEqual([
      { host: 'github', owner: 'acme', name: 'site' },
      { host: 'github', owner: 'acme', name: 'api' },
      { host: 'gitlab', owner: 'team/dev', name: 'tool' },
    ]);
  });

  it('reads the checkouts once for a short time, then again', async () => {
    checkout('a', 'https://github.com/acme/site.git');
    const reading = reader();
    expect(await reading.list()).toHaveLength(1);
    checkout('b', 'https://github.com/acme/api.git');
    expect(await reading.list()).toHaveLength(1);
    now = 60_000;
    expect(await reading.list()).toHaveLength(2);
  });

  it('reads the origins of all checkouts in one statement', async () => {
    const db = await repositoryDatabase();
    try {
      const repository = db.app.get(CheckoutRepository);
      const origins = ['site', 'api', 'tool'];
      for (const name of origins) {
        checkout(name);
        await repository.saveCheckout(name, '', `https://github.com/acme/${name}.git`);
      }
      const reading = new CheckoutRepos(
        {
          env: { SWARMLOOP_ROOT: base, CHECKOUTS_ROOT: join(base, 'checkouts'), SWARMLOOP_REPOS: [] },
        } as unknown as AppConfig,
        clock,
        repository,
      );

      const read = await meterDatabase(db.app.get(DataSource)).measure(() => reading.list());

      expect(read.result.map(({ name }) => name).sort()).toEqual([...origins].sort());
      expect(read.sources.filter((source) => source.includes('"checkouts"'))).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it('is narrowed by SWARMLOOP_REPOS', async () => {
    checkout('a', 'https://github.com/acme/site.git');
    checkout('b', 'https://github.com/acme/api.git');
    expect(await repos({ SWARMLOOP_REPOS: ['b'] })).toEqual([{ host: 'github', owner: 'acme', name: 'api' }]);
  });

  it('skips a checkout with no stored origin, an empty one and one on an unknown host', async () => {
    checkout('a');
    checkout('d', '');
    checkout('b', 'https://example.org/acme/site.git');
    checkout('c', 'https://github.com/acme/ok.git');
    expect(await repos()).toEqual([{ host: 'github', owner: 'acme', name: 'ok' }]);
  });

  it('maps the host of a custom GITHUB_BASE_URL to github', async () => {
    checkout('a', 'https://git.corp.test/acme/site.git');
    expect(await repos({ GITHUB_BASE_URL: 'https://git.corp.test' })).toEqual([
      { host: 'github', owner: 'acme', name: 'site' },
    ]);
  });
});
