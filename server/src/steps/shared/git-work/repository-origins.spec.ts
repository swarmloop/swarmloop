import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import type { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import { RepositoryOrigins } from './repository-origins';

describe('RepositoryOrigins', () => {
  let base: string;
  let origins: RepositoryOrigins;
  const stored = new Map<string, string>();

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'swarmloop-origins-'));
    const checkouts = join(base, 'checkouts');
    stored.clear();
    origins = new RepositoryOrigins(new AppConfig(testEnv({ SWARMLOOP_ROOT: base, CHECKOUTS_ROOT: checkouts })), {
      originOf: async (name: string) => stored.get(name) ?? null,
    } as unknown as CheckoutRepository);
    copyMainWithOrigin(checkouts, 'web');
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('reads the stored origin and its project, not the folder remote that changed after storing', async () => {
    stored.set('web', 'https://code.example/acme/web.git');
    git(join(base, 'checkouts', 'web'), ['remote', 'set-url', 'origin', 'https://elsewhere.example/other/folder.git']);

    await expect(origins.of('web')).resolves.toEqual({
      origin: 'https://code.example/acme/web.git',
      project: 'acme/web',
    });
  });

  it('names an unknown repository', async () => {
    await expect(origins.of('missing')).rejects.toThrow('missing is not a checkout');
  });

  it('refuses a name that is not a checkout name, so it never reaches a path', async () => {
    await expect(origins.of('../checkouts/web')).rejects.toThrow('../checkouts/web is not a checkout');
    await expect(origins.of('/etc')).rejects.toThrow('/etc is not a checkout');
  });

  it('names a repository with no stored origin, or with an empty one', async () => {
    await expect(origins.of('web')).rejects.toThrow('web has no origin');
    stored.set('web', '');
    await expect(origins.of('web')).rejects.toThrow('web has no origin');
  });
});
