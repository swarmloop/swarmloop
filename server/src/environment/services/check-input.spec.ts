import { CHECK_CPU_SHARES, SANDBOX_CPU_SHARES } from '../../sandbox/launch/launch';
import type { PreparedEnvironment } from '../project/types';
import { checkServicesInput, needWithServices, selectedServices } from './check-input';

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

  it('passes the selection it is given, and names none when there is none', () => {
    expect(checkServicesInput({ ...at, cpuSlice: null, selected: [] })).toMatchObject({ selected: [] });
    expect(checkServicesInput({ ...at, cpuSlice: null })).not.toHaveProperty('selected');
  });
});

describe('selectedServices', () => {
  const both = {
    ...prepared,
    services: { config: { compose: 'compose.yaml', use: { db: {}, cache: {} } }, commit: 'a'.repeat(40) },
  } as unknown as PreparedEnvironment;

  it('selects all of use for a check without the key, and for a step', () => {
    expect(selectedServices(both)).toEqual(['db', 'cache']);
    expect(selectedServices(both, 'npm test')).toEqual(['db', 'cache']);
  });

  it('selects the names the entry lists that use holds, and none for an empty list', () => {
    expect(selectedServices(both, { run: 'npm test', services: ['cache', 'gone'] })).toEqual(['cache']);
    expect(selectedServices(both, { run: 'npm test', services: [] })).toEqual([]);
  });
});

describe('needWithServices', () => {
  const key = (name: string, kind: 'agent' | 'service') => ({ repository: 'demo', kind, name });
  const kept: Record<string, { memoryBytes: number; cpus: number }> = {
    own: { memoryBytes: 100, cpus: 3 },
    db: { memoryBytes: 20, cpus: 2 },
    cache: { memoryBytes: 5, cpus: 1 },
  };
  /** An agent that writes code has a larger need than one that reads (`writes`); a service has one need either way. */
  const needs = {
    need: (at: { name: string }, writes: boolean) => ({
      ...kept[at.name],
      memoryBytes: at.name === 'own' && writes ? 400 : kept[at.name].memoryBytes,
    }),
  };

  it("sums the memory of the start and of each service and keeps the start's own cores", () => {
    const own = key('own', 'agent');
    expect(needWithServices(needs, own, [key('db', 'service'), key('cache', 'service')], false)).toEqual({
      memoryBytes: 125,
      cpus: 3,
    });
  });

  it('is the start alone without services', () => {
    expect(needWithServices(needs, key('own', 'agent'), [], false)).toEqual({ memoryBytes: 100, cpus: 3 });
  });

  it('takes the need of an agent that writes for the start only, never for a service', () => {
    expect(needWithServices(needs, key('own', 'agent'), [key('db', 'service')], true)).toEqual({
      memoryBytes: 420,
      cpus: 3,
    });
  });
});
