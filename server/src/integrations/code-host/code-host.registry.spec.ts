import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { assignCodeHost, CodeHostRegistry } from './code-host.registry';

const env = {
  GITLAB_BASE_URL: 'https://gitlab.example',
  GITLAB_TOKEN: 'gl',
  GITHUB_BASE_URL: 'https://github.com',
  GITHUB_TOKEN: 'gh',
};

function registryFor(values: typeof env): CodeHostRegistry {
  return CodeHostRegistry.create(testEnv(values), new FakeClock());
}

describe('code host registry', () => {
  it('returns each named host', async () => {
    const hosts = await registryFor(env).forRun(null);
    expect(hosts.byName('github').name).toBe('github');
    expect(hosts.byName('gitlab').name).toBe('gitlab');
    expect(() => hosts.byName('')).toThrow(/code host is missing/);
  });

  it('names hosts and matches origins without giving a host to call', () => {
    const hosts = registryFor(env);
    expect(hosts.names).toEqual(['github', 'gitlab']);
    expect(hosts.has('gitlab')).toBe(true);
    expect(hosts.has('other')).toBe(false);
    expect(hosts.forOrigin('https://github.com/acme/demo.git')).toBe('github');
    expect('byName' in hosts).toBe(false);
  });

  it('gives git the tokens of the hosts and a read of the repository an origin names', async () => {
    const registry = registryFor(env);
    const access = await registry.gitAccessFor(null);
    expect(access).toMatchObject({ GITHUB_TOKEN: 'gh', GITLAB_TOKEN: 'gl' });
    expect(access.readerFor('https://github.com/acme/demo.git')).toEqual(expect.any(Function));
    expect(access.readerFor('https://elsewhere.example/acme/demo.git')).toBeNull();
  });

  it('matches an https and an ssh origin for each vendor', () => {
    const hosts = registryFor(env);
    expect(hosts.forOrigin('https://github.com/acme/demo.git')).toBe('github');
    expect(hosts.forOrigin('git@github.com:acme/demo.git')).toBe('github');
    expect(hosts.forOrigin('https://gitlab.example/group/demo.git')).toBe('gitlab');
    expect(hosts.forOrigin('ssh://git@gitlab.example/group/demo.git')).toBe('gitlab');
  });

  it('returns nothing when no vendor matches', () => {
    expect(registryFor(env).forOrigin('git@other.example:group/demo.git')).toBeNull();
    expect(registryFor(env).forOrigin('/tmp/demo.git')).toBeNull();
  });
});

describe('code host credentials', () => {
  it('matches an origin to the configured base hostname', () => {
    expect(registryFor(env).forOrigin('git@github.com:acme/demo.git')).toBe('github');
    expect(registryFor({ ...env, GITLAB_BASE_URL: '' }).forOrigin('https://github.com/acme/demo.git')).toBe('github');
    expect(registryFor(env).forOrigin('git@gitlab.example:group/demo.git')).toBe('gitlab');
    expect(registryFor({ ...env, GITHUB_BASE_URL: '' }).forOrigin('ssh://git@gitlab.example/group/demo.git')).toBe(
      'gitlab',
    );
  });

  it('returns nothing for a path, a blank base, or an unknown host', () => {
    expect(registryFor(env).forOrigin('/tmp/demo.git')).toBeNull();
    expect(
      registryFor({ ...env, GITLAB_BASE_URL: '', GITHUB_BASE_URL: '' }).forOrigin('git@gitlab.example:group/demo.git'),
    ).toBeNull();
    expect(
      registryFor({ ...env, GITLAB_BASE_URL: 'not a url' }).forOrigin('git@gitlab.example:group/demo.git'),
    ).toBeNull();
    expect(registryFor(env).forOrigin('git@other.example:group/demo.git')).toBeNull();
    expect(registryFor({ ...env, GITLAB_BASE_URL: '', GITHUB_BASE_URL: '' }).forOrigin('')).toBeNull();
  });

  it('refuses a hostname configured for both hosts', () => {
    expect(() =>
      registryFor({
        ...env,
        GITLAB_BASE_URL: 'https://gitlab.example',
        GITHUB_BASE_URL: 'https://gitlab.example',
      }).forOrigin('git@gitlab.example:group/demo.git'),
    ).toThrow(/gitlab\.example matches both code hosts/);
  });

  it('selects the named credential pair and rejects an empty name', async () => {
    expect(registryFor(env).credentials('github').tokenKey).toBe('GITHUB_TOKEN');
    expect(registryFor(env).credentials('gitlab').baseKey).toBe('GITLAB_BASE_URL');
    expect(() => registryFor(env).credentials('')).toThrow(/code host is missing/);
    const unset = await registryFor({ ...env, GITHUB_TOKEN: '' }).forRun(null);
    expect(() => unset.requiredCredentials('github')).toThrow(/GITHUB_TOKEN is missing/);
  });

  it('keeps one host for the run', () => {
    const run = { codeHost: 'gitlab' };
    assignCodeHost(run, ['github'], true);
    expect(run.codeHost).toBe('github');
    assignCodeHost(run, [null], true);
    expect(run.codeHost).toBe('github');
    expect(() => assignCodeHost(run, ['gitlab'], false)).toThrow(/origin is not github/);
    expect(run.codeHost).toBe('github');
    const mixed = { codeHost: 'gitlab' };
    expect(() => assignCodeHost(mixed, ['github', 'gitlab'], true)).toThrow(/origins use github and gitlab/);
    expect(mixed.codeHost).toBe('gitlab');
  });
});
