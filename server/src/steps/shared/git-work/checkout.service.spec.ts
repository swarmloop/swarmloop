import { mkdtempSync, rmSync, writeFileSync } from 'fs';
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

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'swarmloop-checkout-service-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function service() {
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
  const checkout = new CheckoutService(kernel, CodeHostRegistry.create(config.env, clock), origins);
  return { checkouts, checkout, stored };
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
