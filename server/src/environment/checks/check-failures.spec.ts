import { FakeClock } from '../../core/fake-clock.spec-helpers';
import type { CheckedRepo, EnvironmentInput } from '../project/types';
import { failuresOf, type FailureDeps } from './check-failures';

function setup(after: string) {
  const stored = new Map<string, string>();
  const deps: FailureDeps = {
    clock: new FakeClock(),
    documents: {
      latestBody: jest.fn(async (_key: string, kind: string) => stored.get(kind) ?? null),
      putDocument: jest.fn(async (_run, kind: string, body: string) => {
        stored.set(kind, body);
      }),
    },
    fingerprint: async () => after,
  };
  const repo = {
    prepared: { record: { repo: 'web' } },
    fingerprint: 'f1',
    rows: [{ command: 'npm test' }, { command: 'npm run e2e' }, { command: 'npm run lint' }],
    results: [
      { exitCode: 1, tail: 'red unit' },
      { exitCode: 2, tail: 'red e2e' },
      { exitCode: 0, tail: 'ok' },
    ],
  } as unknown as CheckedRepo;
  const input = { key: 'K', run: {}, step: 'checks' } as unknown as EnvironmentInput;
  return { deps, repo, input, stored };
}

describe('failuresOf', () => {
  it('stores the failed tail of each failed command in the record', async () => {
    const { deps, repo, input, stored } = setup('f1');
    await failuresOf(deps, input, repo);
    expect(JSON.parse(stored.get('checks_fail:web')!)).toMatchObject({
      commands: ['npm test', 'npm run e2e'],
      fingerprint: 'f1',
      logs: { 'npm test': 'red unit', 'npm run e2e': 'red e2e' },
    });
  });

  it('puts the files block of a failed check after its log', async () => {
    const { deps, repo, input } = setup('f1');
    repo.results[1] = { exitCode: 2, tail: 'red e2e', files: 'Files of this check (1 kept)' };
    const failures = await failuresOf(deps, input, repo);
    expect(failures[1].body).toBe(
      'web: required check failed (exit 2):\n$ npm run e2e\nred e2e\n\nFiles of this check (1 kept)',
    );
    expect(failures[0].body).toBe('web: required check failed (exit 1):\n$ npm test\nred unit');
  });

  it('still fails when the checks changed project files', async () => {
    const { deps, repo, input } = setup('f2');
    const failures = await failuresOf(deps, input, repo);
    expect(failures.map((failure) => failure.body)).toContain(
      'web: required checks changed project files. Review those changes and rerun the checks before completing implementation.',
    );
  });
});
