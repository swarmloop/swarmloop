import { RUNTIME_NAMES, runtimeFor } from '../../integrations/agent-runtime/agent-runtime.registry';
import { EGRESS_API } from '../containers/egress';
import { CHECK_NETWORK_ENV, assertLaunchAllowed, envArgs } from './guard';
import { home, launch } from './launch.spec-helpers';
import { SERVICES_URL_ENV, clockVolume, codeVolume, projectCodePath, servicesNetworkName } from './service-names';
import type { ProjectLaunch, SandboxLaunch } from './types';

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

describe('the services of a project launch', () => {
  const project = {
    image: 'swarmloop-env-demo:0123456789ab',
    cliVolume: 'swarmloop-cli-claude-0123456789ab',
    path: '/usr/local/bin:/usr/bin:/bin',
    certFile: false,
    caches: [],
  };
  const services = servicesNetworkName('PROJ-1', 'implement', 2);
  const code = { volume: codeVolume(services, 'db'), containerPath: projectCodePath('db') };
  const clock = { volume: clockVolume(services), containerPath: '/swarmloop/clock' };
  const url = { name: SERVICES_URL_ENV, value: 'http://198.18.0.2:9223' };
  const withServices = (patch: Partial<NonNullable<ProjectLaunch['services']>>, rest: Partial<SandboxLaunch> = {}) =>
    launch({
      runtime: 'claude',
      step: 'implement',
      command: ['claude'],
      egress: { ip: '198.18.3.3' },
      project: { ...project, services: { network: services, hosts: [], env: [], volumes: [], ...patch } },
      ...rest,
    });
  const allowed = (given: SandboxLaunch) => () => assertLaunchAllowed(given, home);

  describe('the network', () => {
    it('accepts the own services network beside an egress address', () => {
      expect(allowed(withServices({}))).not.toThrow();
    });

    it.each([
      ['another run', servicesNetworkName('PROJ-2', 'implement', 2)],
      ['another step', servicesNetworkName('PROJ-1', 'implement-improve', 2)],
      ['a name that is no services network', 'swarmloop-sandbox'],
    ])('refuses the services network of %s', (_name, network) => {
      expect(allowed(withServices({ network }))).toThrow('sandbox network is not allowed');
    });

    it('refuses a services network without an egress address', () => {
      expect(allowed(withServices({}, { egress: undefined }))).toThrow('sandbox network is not allowed');
    });

    it('refuses a services network beside a check network', () => {
      expect(allowed(withServices({}, { network: NETWORK }))).toThrow('sandbox network is not allowed');
    });

    it('still refuses an egress address on a check network', () => {
      expect(allowed(withServices({ network: undefined }, { network: NETWORK }))).toThrow(
        'sandbox network is not allowed',
      );
    });
  });

  describe('the hosts', () => {
    it('accepts service names and an address', () => {
      expect(allowed(withServices({ hosts: ['db', 'legacy-web', '198.18.9.2'] }))).not.toThrow();
    });

    it.each(['db,evil.example', 'a|b', 'Db', 'x\nNO_PROXY=', '*'])('refuses the host %j', (host) => {
      expect(allowed(withServices({ hosts: [host] }))).toThrow('sandbox services host is not allowed');
    });
  });

  describe('the volumes', () => {
    it('accepts the copy at its service path and the clock at its folder', () => {
      expect(allowed(withServices({ volumes: [code, clock] }))).not.toThrow();
    });

    it('accepts the volumes of a check network on a check launch', () => {
      const own = {
        volumes: [
          { volume: codeVolume(NETWORK, 'db'), containerPath: projectCodePath('db') },
          { volume: clockVolume(NETWORK), containerPath: '/swarmloop/clock' },
        ],
      };
      const given = launch({
        runtime: 'claude',
        command: ['claude'],
        network: NETWORK,
        project: { ...project, services: { hosts: [], env: [], ...own } },
      });
      expect(allowed(given)).not.toThrow();
    });

    it.each([
      ['a copy at another path', { ...code, containerPath: '/swarmloop/services/cache' }],
      ['a copy at the clock folder', { ...code, containerPath: '/swarmloop/clock' }],
      ['the clock at a service path', { ...clock, containerPath: projectCodePath('db') }],
      [
        'a copy of another network',
        { ...code, volume: codeVolume(servicesNetworkName('PROJ-1', 'implement', 3), 'db') },
      ],
      ['a volume that is no services volume', { volume: 'swarmloop-checkouts', containerPath: '/swarmloop/clock' }],
    ])('refuses %s', (_name, volume) => {
      expect(allowed(withServices({ volumes: [volume] }))).toThrow('sandbox mount is not allowed');
    });

    it('refuses a volume name with a comma, which could add a field to the mount', () => {
      const network = servicesNetworkName('PROJ,type=bind', 'implement', 2);
      const volume = { volume: codeVolume(network, 'db'), containerPath: projectCodePath('db') };
      expect(allowed(withServices({ network, volumes: [volume] }, { runKey: 'PROJ,type=bind' }))).toThrow(
        'sandbox mount is not allowed',
      );
    });

    it('refuses a volume of a launch that is on no services or check network', () => {
      const given = withServices({ volumes: [code], network: undefined });
      expect(allowed(given)).toThrow('sandbox mount is not allowed');
    });
  });

  describe('SWARMLOOP_SERVICES_URL', () => {
    it('is let through on the own services network', () => {
      expect(envArgs(withServices({ env: [url] }))).toContain(`${url.name}=${url.value}`);
    });

    it('is let through on a check network', () => {
      expect(envArgs(launchWith([url], NETWORK))).toEqual(['--env', `${url.name}=${url.value}`]);
    });

    it('is refused with no network, on another network and on a services network that is not the launch own', () => {
      expect(() => envArgs(launchWith([url]))).toThrow('sandbox env is not allowed');
      expect(() => envArgs(launchWith([url], 'bridge'))).toThrow('sandbox env is not allowed');
      const other = servicesNetworkName('PROJ-2', 'implement', 2);
      expect(() => envArgs(withServices({ env: [url], network: other }))).toThrow('sandbox env is not allowed');
    });

    it('does not open any other name on the services network', () => {
      expect(() => envArgs(withServices({ env: [{ name: 'NODE_OPTIONS', value: 'x' }] }))).toThrow(
        'sandbox env is not allowed',
      );
    });
  });
});
