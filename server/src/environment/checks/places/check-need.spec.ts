import type { WorkKey } from '../../../history/stats/kept-needs';
import type { CheckedRepo } from '../../project/types';
import { checkKeys, checkNeed } from './check-need';

const GB = 1024 ** 3;

const repoOf = (use?: string[]): Pick<CheckedRepo, 'mount' | 'prepared'> =>
  ({
    mount: { hostPath: '/srv/repos/app', containerPath: '/work' },
    prepared: {
      launch: { image: 'img' },
      record: { repo: 'app', config: { checks: [] } },
      ...(use
        ? {
            services: {
              config: { compose: 'c.yml', use: Object.fromEntries(use.map((name) => [name, {}])) },
              commit: 'abc',
            },
          }
        : {}),
    },
  }) as unknown as Pick<CheckedRepo, 'mount' | 'prepared'>;

const check = (name: string): WorkKey => ({ repository: 'app', kind: 'check', name });
const service = (name: string): WorkKey => ({ repository: 'app', kind: 'service', name });

describe('checkKeys', () => {
  it('names one check key for each check and one service key for each service the checks use', () => {
    expect(checkKeys(repoOf(['db', 'cache']), ['unit', 'e2e'])).toEqual([
      check('unit'),
      check('e2e'),
      service('db'),
      service('cache'),
    ]);
  });

  it('names no service key for a repository without services', () => {
    expect(checkKeys(repoOf(), ['unit'])).toEqual([check('unit')]);
  });
});

describe('checkNeed', () => {
  const needs = {
    need: (key: WorkKey) => ({
      memoryBytes: { check: 2, service: 1 }[key.kind as 'check' | 'service'] * GB,
      cpus: key.kind === 'check' ? 1.5 : 0,
    }),
  };

  it('adds the memory of each service to the check’s and keeps the check’s cores', () => {
    expect(checkNeed(needs, repoOf(['db', 'cache']), 'e2e')).toEqual({ memoryBytes: 4 * GB, cpus: 1.5 });
  });

  it('is the check’s own need without services', () => {
    expect(checkNeed(needs, repoOf(), 'unit')).toEqual({ memoryBytes: 2 * GB, cpus: 1.5 });
  });

  it('is undefined without kept needs', () => {
    expect(checkNeed(undefined, repoOf(['db']), 'unit')).toBeUndefined();
  });
});
