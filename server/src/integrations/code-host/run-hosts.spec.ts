import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { CodeHostRegistry } from './code-host.registry';

const env = {
  GITLAB_BASE_URL: 'https://gitlab.example',
  GITLAB_TOKEN: 'gl',
  GITHUB_BASE_URL: 'https://github.com',
  GITHUB_TOKEN: 'gh',
};

async function hostsWithReads() {
  const hosts = await CodeHostRegistry.create(testEnv(env), new FakeClock()).forRun(null);
  const read = (name: 'github' | 'gitlab') =>
    jest.spyOn(hosts.byName(name), 'readDefaultHead').mockResolvedValue({ branch: 'main', sha: 'a', httpCalls: [] });
  return { hosts, github: read('github'), gitlab: read('gitlab') };
}

describe('RunHosts readerFor', () => {
  it('reads the default head of the project of an https origin on its host', async () => {
    const { hosts, github, gitlab } = await hostsWithReads();
    await hosts.readerFor('https://github.com/acme/demo.git')?.();
    expect(github).toHaveBeenCalledWith('acme/demo');
    expect(gitlab).not.toHaveBeenCalled();
  });

  it('reads the default head of the project of an ssh origin on its host', async () => {
    const { hosts, github, gitlab } = await hostsWithReads();
    await hosts.readerFor('git@gitlab.example:group/sub/demo.git')?.();
    expect(gitlab).toHaveBeenCalledWith('group/sub/demo');
    expect(github).not.toHaveBeenCalled();
  });

  it('gives no read when no code host matches the origin', async () => {
    const { hosts } = await hostsWithReads();
    expect(hosts.readerFor('https://elsewhere.example/acme/demo.git')).toBeNull();
    expect(hosts.readerFor('/srv/git/demo.git')).toBeNull();
  });
});
