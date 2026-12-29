import { mkdirSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { StepStopped } from '../../../agent/run/step-stopped';
import type { AppConfig } from '../../../config/env/env';
import { runInHaltScope } from '../../../core/runtime/halt-scope';
import type { CheckoutRepository } from '../../../history/accounts/checkout.repository';
import type { RunEntity } from '../../../history/entities';
import { root } from '../../../history/files/run-paths';
import { worktreePath } from '../../../git/repo-names';
import type { RebasedPublisher } from '../publishing/rebased-publisher';
import { TargetMerge } from './target-merge';

describe('TargetMerge', () => {
  it('ends the target read that a halt of the step cuts with the halt, not as an unchecked repository', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'swarmloop-target-merge-'));
    const config = { env: { SWARMLOOP_ROOT: dataRoot } } as unknown as AppConfig;
    const run = { key: 'PROJ-1', prompt: '' } as unknown as RunEntity;
    mkdirSync(worktreePath(root(config), run.key, 'demo'), { recursive: true });
    const checkouts = {
      originOf: () => Promise.resolve('https://host.example/group/demo.git'),
    } as unknown as CheckoutRepository;
    const halt = new AbortController();
    const publisher = {
      written: (_run: RunEntity, names: string[]) => Promise.resolve(names),
      hostsFor: () => {
        halt.abort(new StepStopped());
        return Promise.reject(new Error('the hosts read was cut'));
      },
    } as unknown as RebasedPublisher;
    const targets = new TargetMerge(config, checkouts, publisher);

    const error: unknown = await runInHaltScope(halt.signal, () => targets.read(run, ['demo'])).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(StepStopped);
  });

  it('leaves a read-only repository out: neither a conflict nor unchecked', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'swarmloop-target-merge-read-only-'));
    const config = { env: { SWARMLOOP_ROOT: dataRoot } } as unknown as AppConfig;
    const run = { key: 'PROJ-2', prompt: '' } as unknown as RunEntity;
    mkdirSync(worktreePath(root(config), run.key, 'legacy'), { recursive: true });
    // Without an origin the repository would be unchecked, so only leaving it out keeps the result empty.
    const checkouts = { originOf: () => Promise.resolve(null) } as unknown as CheckoutRepository;
    const publisher = {
      written: (_run: RunEntity, names: string[]) => Promise.resolve(names.filter((name) => name !== 'legacy')),
    } as unknown as RebasedPublisher;
    const targets = new TargetMerge(config, checkouts, publisher);

    expect(await targets.read(run, ['legacy'])).toEqual({ conflicts: [], unchecked: [] });
  });
});
