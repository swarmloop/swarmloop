import { EGRESS_IP, EGRESS_NETWORK } from '../containers/egress';
import { egressEnv } from '../containers/proxy/egress-env';
import { egressProxyArgs, serviceVolumeMount, servicesVolumeArgs } from './args';
import { home, launch } from './launch.spec-helpers';
import { sandboxArgs } from './launch';
import { SERVICES_URL_ENV, clockVolume, codeVolume, projectCodePath, servicesNetworkName } from './service-names';
import type { ProjectLaunch, SandboxLaunch } from './types';

const OLD_ENV = [
  'HTTPS_PROXY=http://198.18.0.2:3128',
  'HTTP_PROXY=http://198.18.0.2:3128',
  'https_proxy=http://198.18.0.2:3128',
  'http_proxy=http://198.18.0.2:3128',
  'NO_PROXY=localhost,127.0.0.1,::1,198.18.0.2',
  'no_proxy=localhost,127.0.0.1,::1,198.18.0.2',
  'NODE_USE_ENV_PROXY=1',
  'JAVA_TOOL_OPTIONS=-Dhttp.proxyHost=198.18.0.2 -Dhttp.proxyPort=3128 -Dhttps.proxyHost=198.18.0.2 -Dhttps.proxyPort=3128 -Dhttp.nonProxyHosts=localhost|127.0.0.1|198.18.0.2',
].flatMap((item) => ['--env', item]);

function networkArgs(given: SandboxLaunch, network: string | null = null): string[] {
  const args: string[] = [];
  egressProxyArgs(args, given, network);
  return args;
}

const project: ProjectLaunch = {
  image: 'swarmloop-env-demo:0123456789ab',
  cliVolume: 'swarmloop-cli-claude-0123456789ab',
  path: '/usr/local/bin:/usr/bin:/bin',
  certFile: false,
  caches: [],
};
const services = servicesNetworkName('PROJ-1', 'implement', 1);

describe('egressEnv', () => {
  const value = (name: string, hosts?: string[]) => egressEnv(hosts).find((item) => item.name === name)?.value;

  it('is the same with no extra host and with an empty list', () => {
    expect(egressEnv()).toEqual(egressEnv([]));
    expect(value('NO_PROXY')).toBe('localhost,127.0.0.1,::1,198.18.0.2');
    expect(value('JAVA_TOOL_OPTIONS')).toContain('-Dhttp.nonProxyHosts=localhost|127.0.0.1|198.18.0.2');
  });

  it('adds the extra hosts to NO_PROXY, no_proxy and the JVM non-proxy hosts', () => {
    const hosts = ['db', '198.18.9.2'];
    expect(value('NO_PROXY', hosts)).toBe('localhost,127.0.0.1,::1,198.18.0.2,db,198.18.9.2');
    expect(value('no_proxy', hosts)).toBe('localhost,127.0.0.1,::1,198.18.0.2,db,198.18.9.2');
    expect(value('JAVA_TOOL_OPTIONS', hosts)).toMatch(
      /-Dhttp\.nonProxyHosts=localhost\|127\.0\.0\.1\|198\.18\.0\.2\|db\|198\.18\.9\.2$/,
    );
  });
});

describe('egressProxyArgs without services', () => {
  it('gives an egress launch the one network, its address and DNS, and the proxy env', () => {
    expect(networkArgs(launch({ egress: { ip: '198.18.3.3' } }))).toEqual([
      '--network',
      EGRESS_NETWORK,
      '--ip',
      '198.18.3.3',
      '--dns',
      EGRESS_IP,
      ...OLD_ENV,
    ]);
  });

  it('gives a check-network launch that network alone', () => {
    expect(networkArgs(launch({ network: 'swarmloop-check-run-1-3' }))).toEqual([
      '--network',
      'swarmloop-check-run-1-3',
    ]);
  });

  it('gives a launch with no hosts no network and one with hosts its allowlist network', () => {
    expect(networkArgs(launch(), null)).toEqual(['--network', 'none']);
    expect(networkArgs(launch(), 'swarmloop-allow-x')).toEqual(['--network', 'swarmloop-allow-x']);
  });
});

describe('the services volumes', () => {
  const copy = { volume: codeVolume(services, 'db'), containerPath: projectCodePath('db') };

  it('are no arguments without services', () => {
    expect(servicesVolumeArgs(launch())).toEqual([]);
    expect(servicesVolumeArgs(launch({ project }))).toEqual([]);
  });

  it('are one writable volume mount each', () => {
    const given = launch({ project: { ...project, services: { hosts: [], env: [], volumes: [copy] } } });
    expect(servicesVolumeArgs(given)).toEqual([
      '--mount',
      `type=volume,src=${services}-code-db,dst=/swarmloop/services/db,readonly=false`,
    ]);
    expect(serviceVolumeMount('v', '/p', true)).toBe('type=volume,src=v,dst=/p,readonly=true');
  });
});

describe('a project launch with services', () => {
  const claude = { runtime: 'claude' as const, step: 'implement', command: ['claude', '--print', 'hello'] };
  const url = { name: SERVICES_URL_ENV, value: 'http://198.18.3.2:9223' };
  const volumes = [
    { volume: codeVolume(services, 'db'), containerPath: projectCodePath('db') },
    { volume: clockVolume(services), containerPath: '/swarmloop/clock' },
  ];

  it('joins the egress network and the services network, with the services in NO_PROXY and every limit kept', () => {
    const given = launch({
      ...claude,
      egress: { ip: '198.18.3.3' },
      project: { ...project, services: { network: services, hosts: ['db', '198.18.9.2'], env: [url], volumes } },
    });
    const args = sandboxArgs(given, home, '');
    const text = args.join(' ');
    expect(text).toContain(`--network name=${EGRESS_NETWORK},ip=198.18.3.3 --dns ${EGRESS_IP} --network ${services}`);
    expect(args.filter((arg) => arg === '--network')).toHaveLength(2);
    expect(args).toContain('NO_PROXY=localhost,127.0.0.1,::1,198.18.0.2,db,198.18.9.2');
    expect(args).toContain(`${url.name}=${url.value}`);
    expect(text).toContain(`type=volume,src=${services}-code-db,dst=/swarmloop/services/db,readonly=false`);
    expect(text).toContain(`type=volume,src=${services}-clock,dst=/swarmloop/clock,readonly=false`);
    expect(text).toContain('--user 501:501');
    expect(text).toContain('--cap-drop ALL');
    expect(text).toContain('--read-only');
    expect(text).toContain('--entrypoint sh');
  });

  it('builds the arguments of a launch without services when its services are empty', () => {
    const plain = launch({ ...claude, egress: { ip: '198.18.3.3' }, project });
    const empty = launch({
      ...claude,
      egress: { ip: '198.18.3.3' },
      project: { ...project, services: { hosts: [], env: [], volumes: [] } },
    });
    expect(sandboxArgs(empty, home, '')).toEqual(sandboxArgs(plain, home, ''));
  });
});
