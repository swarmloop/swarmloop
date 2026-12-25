import { CHECK_CPU_SHARES, SANDBOX_CPU_SHARES } from '../../sandbox/launch/launch';
import type { PreparedEnvironment } from '../project/types';
import { checkServicesInput } from './check-input';

const services = { compose: 'compose.yaml', use: { db: {} } };
const prepared = {
  launch: { image: 'node:22' },
  record: { repo: 'demo', config: { checks: [] } },
  services: { config: services, commit: 'a'.repeat(40) },
} as unknown as PreparedEnvironment;
const mount = { hostPath: '/work/demo', containerPath: '/work/demo' };
const at = { key: 'r1', step: 'checks', attemptId: 'a1', prepared, mount };

describe('checkServicesInput', () => {
  it('serves the services at the weight of a check, on the cores of its slice', () => {
    const cpuSlice = { cores: [2, 3] };
    expect(checkServicesInput({ ...at, cpuSlice }).served).toEqual({ cpuSlice, cpuShares: CHECK_CPU_SHARES });
  });

  it('serves them at the weight of any other sandbox when no cores are named', () => {
    expect(checkServicesInput({ ...at, cpuSlice: null }).served).toEqual({
      cpuSlice: null,
      cpuShares: SANDBOX_CPU_SHARES,
    });
  });

  it("reads the services in the check's own tree, at the commit the head was prepared at", () => {
    expect(checkServicesInput({ ...at, cpuSlice: null })).toMatchObject({
      key: 'r1',
      step: 'checks',
      attemptId: 'a1',
      services,
      repo: { path: '/work/demo', commit: 'a'.repeat(40) },
    });
  });

  it('names no services for an environment without them', () => {
    const plain = { ...prepared, services: undefined };
    expect(checkServicesInput({ ...at, prepared: plain, cpuSlice: null }).services).toBeUndefined();
  });
});
