import { CHECK_NETWORK_ENV, envArgs } from './guard';
import type { SandboxLaunch } from './types';

const NETWORK = 'swarmloop-check-run-1-3';

function launchWith(env: { name: string; value: string }[], network?: string): SandboxLaunch {
  return { env, ...(network ? { network } : {}) } as unknown as SandboxLaunch;
}

describe('envArgs of a check network', () => {
  it.each(CHECK_NETWORK_ENV)('lets %s through on a check network', (name) => {
    expect(envArgs(launchWith([{ name, value: 'x' }], NETWORK))).toEqual(['--env', `${name}=x`]);
  });

  it.each(CHECK_NETWORK_ENV)('refuses %s with no network or another network', (name) => {
    expect(() => envArgs(launchWith([{ name, value: 'x' }]))).toThrow('sandbox env is not allowed');
    expect(() => envArgs(launchWith([{ name, value: 'x' }], 'bridge'))).toThrow('sandbox env is not allowed');
  });

  it('still refuses any other name on a check network', () => {
    expect(() => envArgs(launchWith([{ name: 'NODE_OPTIONS', value: 'x' }], NETWORK))).toThrow(
      'sandbox env is not allowed',
    );
  });

  it('refuses an empty value and one with a line break', () => {
    expect(() => envArgs(launchWith([{ name: 'TZ', value: '' }], NETWORK))).toThrow('sandbox env is not allowed');
    expect(() => envArgs(launchWith([{ name: 'TZ', value: 'a\nb' }], NETWORK))).toThrow('sandbox env is not allowed');
  });
});
