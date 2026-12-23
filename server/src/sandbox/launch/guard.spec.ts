import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { EGRESS_API } from '../containers/egress';
import { CHECK_NETWORK_ENV, envArgs } from './guard';
import type { SandboxLaunch } from './types';

const NETWORK = 'swarmloop-check-run-1-3';

function launchWith(env: { name: string; value: string }[], network?: string, egress?: { ip: string }): SandboxLaunch {
  return { env, ...(network ? { network } : {}), ...(egress ? { egress } : {}) } as unknown as SandboxLaunch;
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

describe('envArgs behind the egress proxy', () => {
  const egress = { ip: '10.0.0.2' };
  const settings = [
    { name: 'ANTHROPIC_BASE_URL', value: EGRESS_API },
    { name: 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', value: '1' },
  ];

  it.each(settings)('lets $name through with the value the runtime gives', (setting) => {
    expect(envArgs(launchWith([setting], undefined, egress))).toEqual(['--env', `${setting.name}=${setting.value}`]);
  });

  it.each(settings)('refuses another value of $name', (setting) => {
    expect(() => envArgs(launchWith([{ name: setting.name, value: 'other' }], undefined, egress))).toThrow(
      'sandbox env is not allowed',
    );
  });

  it.each(settings)('refuses $name with no egress', (setting) => {
    expect(() => envArgs(launchWith([setting]))).toThrow('sandbox env is not allowed');
  });

  it('lets the credential names of every runtime through, with or without an egress', () => {
    for (const name of RUNTIME_NAMES.flatMap((runtime) => runtimeFor(runtime).credentialNames)) {
      expect(envArgs(launchWith([{ name, value: 'x' }]))).toEqual(['--env', `${name}=x`]);
      expect(envArgs(launchWith([{ name, value: 'x' }], undefined, egress))).toEqual(['--env', `${name}=x`]);
    }
  });
});
