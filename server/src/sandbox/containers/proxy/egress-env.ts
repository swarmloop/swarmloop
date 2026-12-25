import { EGRESS_IP } from './run-args';

const EGRESS_PROXY = `http://${EGRESS_IP}:3128`;

/**
 * Proxy settings for every common tool. JVM builds read them from JAVA_TOOL_OPTIONS.
 * `extraHosts` are reached directly and never through the proxy: a project's services by name and the call door's address.
 */
export function egressEnv(extraHosts: string[] = []): { name: string; value: string }[] {
  const noProxy = ['localhost', '127.0.0.1', '::1', EGRESS_IP, ...extraHosts].join(',');
  const jvm = [
    `-Dhttp.proxyHost=${EGRESS_IP}`,
    '-Dhttp.proxyPort=3128',
    `-Dhttps.proxyHost=${EGRESS_IP}`,
    '-Dhttps.proxyPort=3128',
    `-Dhttp.nonProxyHosts=${['localhost', '127.0.0.1', EGRESS_IP, ...extraHosts].join('|')}`,
  ].join(' ');
  return [
    { name: 'HTTPS_PROXY', value: EGRESS_PROXY },
    { name: 'HTTP_PROXY', value: EGRESS_PROXY },
    { name: 'https_proxy', value: EGRESS_PROXY },
    { name: 'http_proxy', value: EGRESS_PROXY },
    { name: 'NO_PROXY', value: noProxy },
    { name: 'no_proxy', value: noProxy },
    { name: 'NODE_USE_ENV_PROXY', value: '1' },
    { name: 'JAVA_TOOL_OPTIONS', value: jvm },
  ];
}
