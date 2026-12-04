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

describe('RunHosts readRepository', () => {
  it('reads the default head of the project of an https origin on its host', async () => {
    const { hosts, github, gitlab } = await hostsWithReads();
    await hosts.readRepository('https://github.com/acme/demo.git');
    expect(github).toHaveBeenCalledWith('acme/demo');
    expect(gitlab).not.toHaveBeenCalled();
  });

  it('reads the default head of the project of an ssh origin on its host', async () => {
    const { hosts, github, gitlab } = await hostsWithReads();
    await hosts.readRepository('git@gitlab.example:group/sub/demo.git');
    expect(gitlab).toHaveBeenCalledWith('group/sub/demo');
    expect(github).not.toHaveBeenCalled();
  });

  it('fails when no code host matches the origin', async () => {
    const { hosts } = await hostsWithReads();
    await expect(hosts.readRepository('https://elsewhere.example/acme/demo.git')).rejects.toThrow(
      'code host is missing',
    );
  });
});
