import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { FetchFailed, HostUnavailable, SwarmloopError } from '../../core/errors/swarmloop-error';
import { copyMainWithOrigin, git } from '../../testing/git-fixture';
import { storedBase } from './fetch';
import type { RebaseHosts } from './types';

const answers = (status: number) => [
  {
    provider: 'github',
    method: 'GET',
    url: 'https://api.github.com/repos/x/y',
    statusCode: status,
    durationMs: 1,
    error: null,
  },
];

function hostsReading(read: (() => Promise<unknown>) | null): RebaseHosts {
  return {
    GITLAB_BASE_URL: '',
    GITLAB_TOKEN: '',
    GITHUB_BASE_URL: '',
    GITHUB_TOKEN: '',
    clock: new FakeClock(),
    readerFor: () => read,
  };
}

/** A checkout whose origin is a path that is no repository: git ends with fatal and no answer, in words no list knows. */
async function checkoutWithoutOrigin(): Promise<{ clone: string; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-fetch-'));
  const { clone } = copyMainWithOrigin(root, 'demo');
  git(clone, ['remote', 'set-url', 'origin', join(root, 'not-a-repository')]);
  return { clone, root };
}

describe('storedBase fetch through the git host policy', () => {
  beforeEach(() => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('waits with a next try when git ends without an answer and the host API answers', async () => {
    const { clone } = await checkoutWithoutOrigin();
    const error = await storedBase(
      clone,
      'demo',
      null,
      hostsReading(() => Promise.resolve()),
      'prepare',
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostUnavailable);
    expect((error as HostUnavailable).retryAt).toEqual(expect.any(String));
  });

  it('fails with the host reason when the API refuses the token', async () => {
    const { clone } = await checkoutWithoutOrigin();
    const read = () => Promise.reject(new FetchFailed('GITHUB_TOKEN was rejected', answers(401)));
    await expect(storedBase(clone, 'demo', null, hostsReading(read), 'prepare')).rejects.toThrow(
      'GITHUB_TOKEN was rejected',
    );
  });

  it('fails saying there is no such repository when the API answers 404', async () => {
    const { clone } = await checkoutWithoutOrigin();
    const read = () => Promise.reject(new FetchFailed('read failed: HTTP 404', answers(404)));
    await expect(storedBase(clone, 'demo', null, hostsReading(read), 'prepare')).rejects.toThrow(
      'has no such repository',
    );
  });

  it('fails with its reason when the API read cannot reach the host for a missing credential', async () => {
    const { clone } = await checkoutWithoutOrigin();
    const read = () => Promise.reject(new SwarmloopError('GITHUB_TOKEN is missing'));
    await expect(storedBase(clone, 'demo', null, hostsReading(read), 'prepare')).rejects.toThrow(
      'GITHUB_TOKEN is missing',
    );
  });

  it('fails at once with the git reason when no code host serves the origin', async () => {
    const { clone } = await checkoutWithoutOrigin();
    await expect(storedBase(clone, 'demo', null, hostsReading(null), 'prepare')).rejects.toThrow(
      /^demo prepare failed: .*not-a-repository/,
    );
  });

  it('tries the next candidate branch when origin has no main, without asking the API', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-fetch-'));
    const { clone } = copyMainWithOrigin(root, 'demo', 'master');
    const read = () => Promise.reject(new Error('the API was asked'));
    await expect(storedBase(clone, 'demo', null, hostsReading(read), 'prepare')).resolves.toBe('origin/master');
  });
});
