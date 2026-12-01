import type { CheckedRepo, EnvironmentInput } from '../project/types';
import { flakyPasses } from './browser-flaky';

const input = { key: 'K' } as unknown as EnvironmentInput;

function repoWith(results: { exitCode: number; tail: string }[], fingerprint = 'f1'): CheckedRepo {
  return {
    fingerprint,
    prepared: {
      record: {
        repo: 'web',
        config: { checks: ['npm test', { run: 'npx e2e run', name: 'browser', browser: true }] },
      },
    },
    rows: [{ command: 'npm test' }, { command: 'npx e2e run' }],
    results,
  } as unknown as CheckedRepo;
}

function deps(record: object | null) {
  return {
    documents: { latestBody: async () => (record ? JSON.stringify(record) : null) },
  } as never;
}

const failed = {
  commands: ['npm test', 'npx e2e run'],
  fingerprint: 'f1',
  logs: { 'npm test': 'unit red', 'npx e2e run': 'e2e red' },
};
const green = [
  { exitCode: 0, tail: 'unit ok' },
  { exitCode: 0, tail: 'e2e ok' },
];

describe('flakyPasses', () => {
  it('names a browser check that failed on the same files and passes now, with both logs', async () => {
    expect(await flakyPasses(deps(failed), input, repoWith(green))).toEqual([
      { repo: 'web', test: 'browser', failedLog: 'e2e red', passedLog: '$ npx e2e run\ne2e ok' },
    ]);
  });

  it('names none for another fingerprint, a check that is not a browser check, or one that still fails', async () => {
    expect(await flakyPasses(deps(failed), input, repoWith(green, 'f2'))).toEqual([]);
    expect(await flakyPasses(deps(failed), input, repoWith(green))).toHaveLength(1);
    expect(await flakyPasses(deps(null), input, repoWith(green))).toEqual([]);
    const stillRed = [green[0], { exitCode: 1, tail: 'e2e red again' }];
    expect(await flakyPasses(deps(failed), input, repoWith(stillRed))).toEqual([]);
    expect(await flakyPasses(deps({ ...failed, commands: ['npm test'] }), input, repoWith(green))).toEqual([]);
  });
});
