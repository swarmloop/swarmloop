import { STEADY_NOW } from '../render/steady-page';
import {
  CLOCK_PATH,
  FAKETIME_LIBRARY,
  SERVICES_LABEL,
  SERVICES_NETWORK_PREFIX,
  SERVICES_URL_ENV,
  SERVICE_DOOR_PORT,
  SERVICE_NAME,
  callDoorFile,
  clockText,
  clockVolume,
  codeVolume,
  isServicesNetworkOf,
  isServicesVolume,
  namedVolume,
  projectCodePath,
  repoVolume,
  serviceContainer,
  servicesLabel,
  servicesNetworkName,
  servicesUrl,
} from './service-names';

describe('service names', () => {
  it('names the call door, its file and its URL by the proxy address', () => {
    expect(SERVICE_DOOR_PORT).toBe(9223);
    expect(callDoorFile('198.18.5.2')).toBe('call-198.18.5.2.json');
    expect(SERVICES_URL_ENV).toBe('SWARMLOOP_SERVICES_URL');
    expect(servicesUrl('198.18.5.2')).toBe('http://198.18.5.2:9223');
  });

  it('derives the container, volumes and label from the network name', () => {
    const network = 'swarmloop-check-ab12-3';
    expect(serviceContainer(network, 'db')).toBe('swarmloop-check-ab12-3-db');
    expect(codeVolume(network, 'legacy')).toBe('swarmloop-check-ab12-3-code-legacy');
    expect(clockVolume(network)).toBe('swarmloop-check-ab12-3-clock');
    expect(repoVolume(network, 'legacy', 2)).toBe('swarmloop-check-ab12-3-repo-legacy-2');
    expect(namedVolume(network, 'pgdata')).toBe('swarmloop-check-ab12-3-volume-pgdata');
    expect(SERVICES_LABEL).toBe('swarmloop.services');
    expect(servicesLabel(network)).toBe('swarmloop.services=swarmloop-check-ab12-3');
  });

  it('fixes the paths in the project container and in a service', () => {
    expect(projectCodePath('legacy')).toBe('/swarmloop/services/legacy');
    expect(CLOCK_PATH).toBe('/swarmloop/clock/now');
    expect(FAKETIME_LIBRARY).toBe('/swarmloop/faketime/libfaketime.so.1');
  });

  it('writes the clock file in libfaketime absolute form', () => {
    expect(clockText(STEADY_NOW)).toBe('@2026-01-01 12:00:00');
  });

  describe('the services network of an agent step', () => {
    it('is named by run, step and number', () => {
      expect(SERVICES_NETWORK_PREFIX).toBe('swarmloop-services-');
      expect(servicesNetworkName('ab', 'implement', 2)).toBe('swarmloop-services-ab-implement-2');
    });

    it('belongs to its own run key and step only', () => {
      const name = servicesNetworkName('ab', 'implement', 12);
      expect(isServicesNetworkOf(name, 'ab', 'implement')).toBe(true);
      expect(isServicesNetworkOf(name, 'cd', 'implement')).toBe(false);
      expect(isServicesNetworkOf(name, 'ab', 'implement-improve')).toBe(false);
    });

    it('does not belong to a run whose key only starts the same', () => {
      expect(isServicesNetworkOf(servicesNetworkName('ab', 'implement', 1), 'a', 'b-implement')).toBe(false);
      expect(isServicesNetworkOf(servicesNetworkName('a', 'implement', 1), 'ab', 'implement')).toBe(false);
    });

    it('needs a number after the step', () => {
      expect(isServicesNetworkOf('swarmloop-services-ab-implement-x', 'ab', 'implement')).toBe(false);
      expect(isServicesNetworkOf('swarmloop-services-ab-implement-', 'ab', 'implement')).toBe(false);
      expect(isServicesNetworkOf('swarmloop-services-ab-implement-1-db', 'ab', 'implement')).toBe(false);
    });
  });

  describe('isServicesVolume', () => {
    it('accepts the copy and the clock volume of both kinds of network', () => {
      expect(isServicesVolume('swarmloop-check-ab12-3-code-legacy')).toBe(true);
      expect(isServicesVolume('swarmloop-check-ab12-3-clock')).toBe(true);
      expect(isServicesVolume('swarmloop-services-ab-implement-2-code-db')).toBe(true);
      expect(isServicesVolume('swarmloop-services-ab-implement-2-clock')).toBe(true);
    });

    it('accepts a repository-path and a named volume of both kinds of network', () => {
      for (const network of ['swarmloop-check-ab12-3', 'swarmloop-services-ab-implement-2']) {
        expect(isServicesVolume(repoVolume(network, 'legacy', 0))).toBe(true);
        expect(isServicesVolume(namedVolume(network, 'pg_data.1'))).toBe(true);
      }
    });

    it('refuses a network, a container and an unrelated volume', () => {
      expect(isServicesVolume('swarmloop-check-ab12-3-repo-db')).toBe(false);
      expect(isServicesVolume('swarmloop-check-ab12-3-volume-')).toBe(false);
      expect(isServicesVolume('swarmloop-check-ab12-3-repo-DB-0')).toBe(false);
      expect(isServicesVolume('swarmloop-check-ab12-3')).toBe(false);
      expect(isServicesVolume('swarmloop-services-ab-implement-2')).toBe(false);
      expect(isServicesVolume('swarmloop-check-ab12-3-db')).toBe(false);
      expect(isServicesVolume('swarmloop-cli-bundle')).toBe(false);
    });
  });

  describe('the service name pattern', () => {
    it('accepts a short label', () => {
      expect(SERVICE_NAME.test('db')).toBe(true);
      expect(SERVICE_NAME.test('legacy-web')).toBe(true);
    });

    it('refuses a leading digit, a capital and a name over 31 characters', () => {
      expect(SERVICE_NAME.test('1db')).toBe(false);
      expect(SERVICE_NAME.test('Db')).toBe(false);
      expect(SERVICE_NAME.test('a'.repeat(31))).toBe(true);
      expect(SERVICE_NAME.test('a'.repeat(32))).toBe(false);
    });
  });
});
