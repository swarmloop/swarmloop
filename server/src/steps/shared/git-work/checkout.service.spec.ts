import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { CodeHostRegistry } from '../../../integrations/code-host/code-host.registry';
import { copyMainWithOrigin, git } from '../../../testing/git-fixture';
import type { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import type { StepKernel } from '../../step-kernel';
import { CheckoutService } from './checkout.service';
import { RepositoryAccess } from './repository-access';

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'swarmloop-checkout-service-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function service(readOnly: string[] = []) {
  const checkouts = join(base, 'checkouts');
  const config = new AppConfig(
    testEnv({
      SWARMLOOP_ROOT: join(base, 'root'),
      CHECKOUTS_ROOT: checkouts,
      GITLAB_BASE_URL: 'https://gitlab.example',
      GITLAB_TOKEN: 'token',
    }),
  );
  const clock = new FakeClock();
  const kernel = { config, clock, runs: { recordBaseTips: async () => undefined } } as unknown as StepKernel;
  const stored = new Map<string, string>();
  const origins = { originOf: async (name: string) => stored.get(name) ?? null } as unknown as CheckoutRepository;
  const backlogs = { readOnlyOfRun: async () => readOnly };
  const access = new RepositoryAccess(backlogs as never);
  const checkout = new CheckoutService(kernel, CodeHostRegistry.create(config.env, clock), origins, access);
  return { checkouts, checkout, stored, root: join(base, 'root') };
}

describe('CheckoutService.mainOf', () => {
  it('fetches the default branch of origin and names its ref, with the path of the checkout', async () => {
    const { checkouts, checkout, stored } = service();
    const web = copyMainWithOrigin(checkouts, 'web');
    stored.set('web', git(web.clone, ['remote', 'get-url', 'origin']));
    git(web.clone, ['switch', 'main']);
    writeFileSync(join(web.clone, 'fresh.ts'), 'x\n');
    git(web.clone, ['add', 'fresh.ts']);
    git(web.clone, ['commit', '-m', 'fresh']);
    git(web.clone, ['push', 'origin', 'main']);
    const head = git(web.clone, ['rev-parse', 'HEAD']);
    git(web.clone, ['reset', '--hard', 'HEAD~1']);

    const main = await checkout.mainOf('web', 'ada');

    expect(main.path).toBe(web.clone);
    expect(main.ref).toBe('origin/main');
    expect(git(main.path, ['rev-parse', main.ref])).toBe(head);
  });

  it('fetches from the stored origin and not from the folder remote', async () => {
    const { checkouts, checkout, stored } = service();
    const web = copyMainWithOrigin(checkouts, 'web');
    stored.set('web', 'https://gitlab.example/group/web.git');
    git(web.clone, ['config', `url.${web.remote}.insteadOf`, 'https://oauth2:token@gitlab.example/group/web.git']);
    git(web.clone, ['remote', 'set-url', 'origin', join(checkouts, 'not-a-repository')]);

    const main = await checkout.mainOf('web', 'ada');

    expect(main.ref).toBe('origin/main');
  });

  it('refuses a name that is not a checkout name', async () => {
    const { checkout } = service();
    await expect(checkout.mainOf('../web', 'ada')).rejects.toThrow('checkout name is invalid');
  });
});

describe('CheckoutService.classified', () => {
  it('names the code host of the stored origin, whatever the folder remote says', async () => {
    const { checkouts, checkout, stored } = service();
    const web = copyMainWithOrigin(checkouts, 'web');
    git(web.clone, ['remote', 'set-url', 'origin', 'https://elsewhere.example/group/web.git']);
    stored.set('web', 'https://gitlab.example/group/web.git');

    expect(await checkout.classified({ name: 'web', path: web.clone })).toBe('gitlab');
  });

  it('is none for a checkout with no stored origin or an empty one', async () => {
    const { checkouts, checkout, stored } = service();
    const web = copyMainWithOrigin(checkouts, 'web');
    expect(await checkout.classified({ name: 'web', path: web.clone })).toBeNull();
    stored.set('web', '');
    expect(await checkout.classified({ name: 'web', path: web.clone })).toBeNull();
  });
});

describe('CheckoutService.ensureDetached', () => {
  const run = { id: 1, parentRunId: null, key: 'PROJ-1', codeHost: 'gitlab', startedBy: null };

  /** A new commit on the remote default branch that the checkout has not fetched yet. */
  function moveMain(clone: string, file: string): void {
    git(clone, ['switch', 'main']);
    writeFileSync(join(clone, file), 'x\n');
    git(clone, ['add', file]);
    git(clone, ['commit', '-m', file]);
    git(clone, ['push', 'origin', 'main']);
  }

  it('puts a read-only repository detached on main and a written one on the branch the prompt names', async () => {
    const { checkouts, checkout, stored, root } = service(['api']);
    const web = copyMainWithOrigin(checkouts, 'web');
    const api = copyMainWithOrigin(checkouts, 'api');
    stored.set('web', git(web.clone, ['remote', 'get-url', 'origin']));
    stored.set('api', git(api.clone, ['remote', 'get-url', 'origin']));
    git(web.clone, ['switch', '-c', 'feature/x']);
    writeFileSync(join(web.clone, 'x.ts'), 'x\n');
    git(web.clone, ['add', 'x.ts']);
    git(web.clone, ['commit', '-m', 'x']);
    git(web.clone, ['push', 'origin', 'feature/x']);
    const feature = git(web.clone, ['rev-parse', 'HEAD']);
    git(web.clone, ['switch', 'main']);
    const main = git(api.clone, ['rev-parse', 'HEAD']);

    const names = await checkout.ensureDetached(run, ['web', 'api'], 'branch: feature/x\n', false);

    expect(names).toEqual(['api']);
    expect(git(join(root, 'worktrees', 'PROJ-1', 'web'), ['rev-parse', 'HEAD'])).toBe(feature);
    expect(git(join(root, 'worktrees', 'PROJ-1', 'api'), ['rev-parse', 'HEAD'])).toBe(main);
    expect(git(join(root, 'worktrees', 'PROJ-1', 'api'), ['branch', '--show-current'])).toBe('');
  });

  it('leaves a dirty read-only copy as it is when main moved', async () => {
    const { checkouts, checkout, stored, root } = service(['api']);
    const api = copyMainWithOrigin(checkouts, 'api');
    stored.set('api', git(api.clone, ['remote', 'get-url', 'origin']));
    await checkout.ensureDetached(run, ['api'], null, false);
    const worktree = join(root, 'worktrees', 'PROJ-1', 'api');
    writeFileSync(join(worktree, 'scratch.txt'), 'installed\n');
    const before = git(worktree, ['rev-parse', 'HEAD']);
    moveMain(api.clone, 'next.ts');

    await expect(checkout.ensureDetached(run, ['api'], null, false)).resolves.toEqual(['api']);

    expect(readFileSync(join(worktree, 'scratch.txt'), 'utf8')).toBe('installed\n');
    expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(before);
  });

  it('discards the throwaway changes of a copy that stood read only once it is written again, and keeps ignored files', async () => {
    const { checkouts, checkout, stored, root } = service(['api']);
    const api = copyMainWithOrigin(checkouts, 'api');
    stored.set('api', git(api.clone, ['remote', 'get-url', 'origin']));
    moveMain(api.clone, 'tracked.ts');
    await checkout.ensureDetached(run, ['api'], null, false);
    const worktree = join(root, 'worktrees', 'PROJ-1', 'api');
    writeFileSync(join(worktree, 'tracked.ts'), 'edited\n');
    writeFileSync(join(worktree, 'scratch.txt'), 'installed\n');
    appendFileSync(join(api.clone, '.git', 'info', 'exclude'), 'ignored.log\n');
    writeFileSync(join(worktree, 'ignored.log'), 'kept\n');
    moveMain(api.clone, 'next.ts');

    const written = service();
    written.stored.set('api', git(api.clone, ['remote', 'get-url', 'origin']));
    await written.checkout.ensureDetached(run, ['api'], null, false);

    expect(readFileSync(join(worktree, 'tracked.ts'), 'utf8')).toBe('x\n');
    expect(existsSync(join(worktree, 'scratch.txt'))).toBe(false);
    expect(readFileSync(join(worktree, 'ignored.log'), 'utf8')).toBe('kept\n');
    expect(git(worktree, ['rev-parse', 'HEAD'])).toBe(git(api.clone, ['rev-parse', 'main']));
  });

  it('still refuses a dirty written copy whose base moved', async () => {
    const { checkouts, checkout, stored, root } = service();
    const web = copyMainWithOrigin(checkouts, 'web');
    stored.set('web', git(web.clone, ['remote', 'get-url', 'origin']));
    await checkout.ensureDetached(run, ['web'], null, false);
    writeFileSync(join(root, 'worktrees', 'PROJ-1', 'web', 'edit.ts'), 'x\n');
    moveMain(web.clone, 'next.ts');

    await expect(checkout.ensureDetached(run, ['web'], null, false)).rejects.toThrow('web worktree is dirty');
  });
});
