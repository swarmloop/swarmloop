import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../../config/env/env';
import { testEnv } from '../../../../config/env/env.spec-helpers';
import { FakeClock } from '../../../../core/fake-clock.spec-helpers';
import { CodeHostRegistry } from '../../../../integrations/code-host/code-host.registry';
import { CheckoutService } from '../../../../steps/shared/git-work/checkout.service';
import type { StepKernel } from '../../../../steps/step-kernel';
import { copyMainWithOrigin, git } from '../../../../testing/git-fixture';
import { BacklogTurnWorkspace } from './turn-workspace';

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'swarmloop-turn-workspace-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function workspace(stored = new Map<string, string>()) {
  const checkouts = join(base, 'checkouts');
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: join(base, 'root'), CHECKOUTS_ROOT: checkouts }));
  const clock = new FakeClock();
  // A turn is not a run: the store of base tips finds no run for its key and changes nothing.
  const kernel = { config, clock, runs: { recordBaseTips: async () => undefined } } as unknown as StepKernel;
  // The stored origin of a checkout is what its folder shows when the table is asked, unless the test stores another.
  const origins = {
    originOf: async (name: string) => stored.get(name) ?? git(join(checkouts, name), ['remote', 'get-url', 'origin']),
  };
  const service = new CheckoutService(kernel, CodeHostRegistry.create(config.env, clock), origins as never);
  return { checkouts, turns: new BacklogTurnWorkspace(service, config), root: join(base, 'root') };
}

/** A new commit on the remote default branch that the checkout has not fetched yet. */
function pushHead(checkout: { clone: string }, file: string): string {
  git(checkout.clone, ['switch', 'main']);
  writeFileSync(join(checkout.clone, file), 'x\n');
  git(checkout.clone, ['add', file]);
  git(checkout.clone, ['commit', '-m', file]);
  git(checkout.clone, ['push', 'origin', 'main']);
  return git(checkout.clone, ['rev-parse', 'HEAD']);
}

describe('BacklogTurnWorkspace', () => {
  it('makes a read only worktree of each repository at the fetched head of its default branch', async () => {
    const { checkouts, turns, root } = workspace();
    const web = copyMainWithOrigin(checkouts, 'web');
    copyMainWithOrigin(checkouts, 'api');
    const head = pushHead(web, 'fresh.ts');
    git(web.clone, ['reset', '--hard', 'HEAD~1']);

    const opened = await turns.open({ owner: 'ada', repositories: ['web', 'api'] }, 'turn-1');

    expect(opened.repositories.map(({ name }) => name)).toEqual(['api', 'web']);
    expect(opened.workspace).toBe(join(root, 'worktrees', 'turn-1'));
    expect(opened.mounts.map((mount) => [mount.containerPath, mount.readonly])).toEqual([
      ['/work/api', true],
      ['/work/web', true],
    ]);
    expect(git(join(opened.workspace, 'web'), ['rev-parse', 'HEAD'])).toBe(head);
    expect(existsSync(join(opened.workspace, 'web', 'fresh.ts'))).toBe(true);
    await turns.close('turn-1');
  });

  it('gives each repository its origin as its address, and the commit its default branch is at', async () => {
    const { checkouts, turns } = workspace();
    const web = copyMainWithOrigin(checkouts, 'web');
    const head = pushHead(web, 'fresh.ts');
    git(web.clone, ['reset', '--hard', 'HEAD~1']);

    const opened = await turns.open({ owner: 'ada', repositories: ['web'] }, 'turn-1');

    expect(opened.repositories).toEqual([{ name: 'web', address: web.remote, commit: head }]);
    await turns.close('turn-1');
  });

  it('gives an origin that holds a user and a token as an address without them, with the fetch run offline', async () => {
    const stored = new Map<string, string>();
    const { checkouts, turns } = workspace(stored);
    const web = copyMainWithOrigin(checkouts, 'web');
    const head = pushHead(web, 'fresh.ts');
    git(web.clone, ['reset', '--hard', 'HEAD~1']);
    // The checkout's own origin holds the credential and is fetched through a local shell; the stored origin is the bare
    // path, so no code host is asked for it.
    git(web.clone, ['remote', 'set-url', 'origin', `ssh://user:token@example.test${web.remote}`]);
    git(web.clone, ['config', 'core.sshCommand', `sh -c 'eval "$2"' ssh`]);
    git(web.clone, ['config', 'ssh.variant', 'simple']);
    stored.set('web', web.remote);
    const sshCommand = process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_SSH_COMMAND;
    try {
      const opened = await turns.open({ owner: 'ada', repositories: ['web'] }, 'turn-1');

      expect(opened.repositories).toEqual([{ name: 'web', address: `ssh://example.test${web.remote}`, commit: head }]);
      await turns.close('turn-1');
    } finally {
      if (sshCommand !== undefined) process.env.GIT_SSH_COMMAND = sshCommand;
    }
  });

  it('removes the worktrees when the turn is closed, and closing again does nothing', async () => {
    const { checkouts, turns, root } = workspace();
    const web = copyMainWithOrigin(checkouts, 'web');
    await turns.open({ owner: 'ada', repositories: ['web'] }, 'turn-1');

    await turns.close('turn-1');
    await turns.close('turn-1');

    expect(existsSync(join(root, 'worktrees', 'turn-1'))).toBe(false);
    expect(git(web.clone, ['worktree', 'list']).split('\n')).toHaveLength(1);
  });

  it('removes what it made and fails with the reason when a repository cannot be opened', async () => {
    const { checkouts, turns, root } = workspace();
    const web = copyMainWithOrigin(checkouts, 'web');

    await expect(turns.open({ owner: 'ada', repositories: ['web', 'missing'] }, 'turn-1')).rejects.toThrow(
      'missing is not a git checkout',
    );

    expect(existsSync(join(root, 'worktrees', 'turn-1'))).toBe(false);
    expect(git(web.clone, ['worktree', 'list']).split('\n')).toHaveLength(1);
  });
});
