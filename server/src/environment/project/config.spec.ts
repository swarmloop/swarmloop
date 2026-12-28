import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { makeRepo, writeFiles } from '../../git/repo.spec-helpers';
import { fromDevcontainer, lifecycleCommand, stripJsonComments } from '../image/devcontainer-config';
import {
  DEVCONTAINER_FILES,
  SWARMLOOP_FILE,
  checkCores,
  fromSwarmloop,
  isEnvironmentFile,
  readEnvironmentConfig,
} from './config';

describe('fromSwarmloop', () => {
  it('reads the new keys', () => {
    const config = fromSwarmloop(
      JSON.stringify({
        version: 1,
        image: 'node:22',
        setup: 'npm ci',
        checks: ['npm test'],
        cache: ['/home/sandbox/.npm'],
      }),
    );
    expect(config).toEqual({
      source: '.swarmloop.json',
      image: 'node:22',
      setup: 'npm ci',
      cache: ['/home/sandbox/.npm'],
      checks: ['npm test'],
    });
  });

  it('reads a check as a command string or as an object with an optional name and paths', () => {
    const checks = fromSwarmloop(
      JSON.stringify({
        version: 1,
        image: 'a',
        checks: [
          'npm test',
          { run: 'npm run lint' },
          { run: 'npm test -w server', name: 'server', paths: ['server/'] },
        ],
      }),
    ).checks;
    expect(checks).toEqual([
      'npm test',
      { run: 'npm run lint' },
      { run: 'npm test -w server', name: 'server', paths: ['server/'] },
    ]);
  });

  it('rejects a check that is neither a string nor an object, and names the accepted forms', () => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', checks: [5] }))).toThrow(
      '.swarmloop.json: "checks" entries must be a command string or an object with "run", and optionally "name", "paths", "browser", "artifacts", "cores", "browserCores" and "services"',
    );
  });

  it.each([
    ['an empty run', { run: '' }, '"checks[0].run" is not allowed to be empty'],
    ['no run', { name: 'x' }, '"checks[0].run" is required'],
    ['an unknown key', { run: 'x', path: ['a'] }, '"checks[0].path" is not allowed'],
    ['paths that are not an array', { run: 'x', paths: 'server/' }, '"checks[0].paths" must be an array'],
    ['empty paths', { run: 'x', paths: [] }, '"checks[0].paths" must contain at least 1 items'],
    ['no cores at all', { run: 'x', cores: 0 }, '"checks[0].cores" must be greater than or equal to 1'],
    ['half a core', { run: 'x', cores: 1.5 }, '"checks[0].cores" must be an integer'],
    ['cores as text', { run: 'x', cores: '4' }, '"checks[0].cores" must be a number'],
    [
      'browser cores on a check without a browser',
      { run: 'x', browserCores: 2 },
      '"checks[0].browserCores" is only for a check with "browser": true',
    ],
    [
      'browser cores below one',
      { run: 'x', browser: true, browserCores: 0 },
      '"checks[0].browserCores" must be greater than or equal to 1',
    ],
  ])('rejects a check object with %s and names the field', (_label, entry, message) => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', checks: [entry] }))).toThrow(
      `.swarmloop.json: ${message}`,
    );
  });

  it('reads the docs as given, and has no key without them', () => {
    const base = { version: 1, image: 'a', checks: ['npm test'] };
    expect(fromSwarmloop(JSON.stringify({ ...base, docs: ['docs/', 'README.md'] })).docs).toEqual([
      'docs/',
      'README.md',
    ]);
    expect(fromSwarmloop(JSON.stringify(base))).not.toHaveProperty('docs');
  });

  it('reads services as given, and has no key without them', () => {
    const base = { version: 1, image: 'a', checks: ['npm test'] };
    const services = {
      compose: 'compose.yaml',
      use: { db: {}, legacy: { code: '/var/www', clock: true, repository: 'legacy', commit: 'a'.repeat(40) } },
    };
    expect(fromSwarmloop(JSON.stringify({ ...base, services })).services).toEqual(services);
    expect(fromSwarmloop(JSON.stringify(base))).not.toHaveProperty('services');
  });

  it('reads the services a check names, with an empty list as none', () => {
    const services = { compose: 'compose.yaml', use: { db: {}, cache: {} } };
    const checks = [{ run: 'npm test', services: ['db'] }, { run: 'npm run lint', services: [] }, 'npm run build'];
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a', services, checks })).checks).toEqual(checks);
  });

  it.each([
    ['the manifest has services', { compose: 'compose.yaml', use: { db: {} } }, 'ghost'],
    ['the manifest has no services', undefined, 'db'],
  ])(
    'refuses a check that names a service the use of the manifest lacks, naming it, when %s',
    (_name, services, name) => {
      const checks = [{ run: 'npm test', services: ['db', 'ghost'] }];
      expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', services, checks }))).toThrow(
        `.swarmloop.json: "services" names ${name}, which "services.use" does not define`,
      );
    },
  );

  describe('architecture', () => {
    const base = { version: 1, image: 'a', checks: ['npm test'] };
    const section = {
      version: 1,
      has: ['database'],
      rules: {
        modules: { check: ['lint', 'tests'], proof: 'proofs/modules.spec.ts' },
        boundaries: { review: 'the stack has no tool' },
        schema: { changed: 'no foreign keys here' },
      },
    };

    it('reads the section as given, and has no key without it', () => {
      expect(fromSwarmloop(JSON.stringify({ ...base, architecture: section })).architecture).toEqual(section);
      expect(fromSwarmloop(JSON.stringify(base))).not.toHaveProperty('architecture');
    });

    it.each([
      ['an unknown version', { ...section, version: 2 }, 'architecture.version'],
      ['an unknown rule id', { ...section, rules: { nonsense: { review: 'x' } } }, 'architecture.rules'],
      [
        'an entry of another form',
        { ...section, rules: { modules: { check: 'lint', review: 'x' } } },
        'architecture.rules.modules',
      ],
    ])('refuses %s, naming the path', (_name, architecture, path) => {
      expect(() => fromSwarmloop(JSON.stringify({ ...base, architecture }))).toThrow(path);
    });
  });

  it('refuses services with an empty use', () => {
    const services = { compose: 'compose.yaml', use: {} };
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', services }))).toThrow(
      /^\.swarmloop\.json: .*use/,
    );
  });

  it.each([
    ['not an array', 'docs/', '"docs" must be an array'],
    ['an empty array', [], '"docs" must contain at least 1 items'],
    ['an empty entry', [''], '"docs[0]" is not allowed to be empty'],
  ])('rejects docs that are %s', (_label, docs, message) => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', docs }))).toThrow(
      `.swarmloop.json: ${message}`,
    );
  });

  it('names the new key for a key of the first format', () => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', install: 'x', verify: ['y'] }))).toThrow(
      '.swarmloop.json: "install" is now "setup", "verify" is now "checks"',
    );
  });

  it('reads a network kept to the setup', () => {
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a', network: 'setup' })).network).toBe('setup');
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a' })).network).toBeUndefined();
    expect(
      fromDevcontainer(JSON.stringify({ image: 'a', customizations: { swarmloop: { network: 'setup' } } }), 'x.json')
        .network,
    ).toBe('setup');
  });

  it('reads a Dockerfile under .swarmloop with that folder as the build context', () => {
    const config = fromSwarmloop(
      JSON.stringify({ version: 1, dockerfile: '.swarmloop/Dockerfile', setup: 'npm ci', checks: ['lint'] }),
    );
    expect(config).toMatchObject({ dockerfile: '.swarmloop/Dockerfile', context: '.swarmloop', checks: ['lint'] });
  });

  it.each([
    ['neither image nor dockerfile', { version: 1 }],
    ['both', { version: 1, image: 'a', dockerfile: '.swarmloop/D' }],
    ['a dockerfile outside .swarmloop', { version: 1, dockerfile: 'Dockerfile' }],
    ['a cache outside the home', { version: 1, image: 'a', cache: ['/tmp/x'] }],
    ['version 2', { version: 2, image: 'a' }],
    ['an unknown network', { version: 1, image: 'a', network: 'all' }],
    ['the old install key', { version: 1, image: 'a', install: 'npm ci' }],
  ])('rejects %s', (_name, raw) => {
    expect(() => fromSwarmloop(JSON.stringify(raw))).toThrow(SwarmloopError);
  });

  it("rejects text that is not JSON after an edit, with its line and the parser's words", () => {
    const text = '{\n  "version": 1,\n  "checks": ["a",]\n}';
    expect(() => fromSwarmloop(text)).toThrow(
      `.swarmloop.json: is not valid JSON after an edit, line 3: ${parserWords(text)}`,
    );
  });

  it("says a conflict is still in the file, with the marker line and the parser's words", () => {
    const text = '{\n  "version": 1,\n<<<<<<< HEAD\n  "checks": ["a"]\n=======\n  "checks": ["b"]\n>>>>>>> main\n}';
    expect(() => fromSwarmloop(text)).toThrow(
      `.swarmloop.json: still holds the markers of a merge conflict at line 3: ${parserWords(text)}`,
    );
  });
});

/** The message JSON.parse gives for a text that is not JSON, which the error repeats. */
function parserWords(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as SyntaxError).message;
  }
  throw new Error('the text parses');
}

describe('browser checks of the manifest', () => {
  const screens = {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] }],
  };
  const manifest = (checks: unknown[], extra: object = {}) =>
    JSON.stringify({ version: 1, image: 'a', checks, ...extra });

  it('reads browser and artifacts, and leaves a check without them as it is', () => {
    const checks = [{ run: 'npx e2e', browser: true, artifacts: 'out/' }, { run: 'npm test' }, 'npm run lint'];
    expect(fromSwarmloop(manifest(checks, { screens })).checks).toEqual(checks);
  });

  it('refuses an artifacts folder outside the repository', () => {
    expect(() => fromSwarmloop(manifest([{ run: 'x', artifacts: '../out' }]))).toThrow(
      '"artifacts" must be a path inside the repository',
    );
  });

  it('refuses a browser check when the manifest has no screens', () => {
    expect(() => fromSwarmloop(manifest([{ run: 'npx e2e', browser: true }]))).toThrow(
      'a browser check needs "screens"',
    );
  });
});

describe('the cores of a check', () => {
  it('reads cores and browserCores, and leaves a check without them as it is', () => {
    const screens = {
      serve: 's',
      url: 'http://localhost:3000',
      pages: [{ name: 'h', path: '/', sizes: [{ width: 1, height: 1 }] }],
    };
    const checks = [{ run: 'a', cores: 1 }, { run: 'b', browser: true, cores: 2, browserCores: 3 }, 'c'];
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a', checks, screens })).checks).toEqual(checks);
  });

  it('gives a check that names none 4 cores and no browser cores, and a browser check that names none 2 for its browser', () => {
    expect([checkCores('npm test'), checkCores({ run: 'x' }), checkCores(undefined)]).toEqual(
      Array(3).fill({ command: 4, browser: 0 }),
    );
    expect(checkCores({ run: 'x', browser: true })).toEqual({ command: 4, browser: 2 });
  });

  it('gives the cores a check names', () => {
    expect(checkCores({ run: 'x', cores: 1 })).toEqual({ command: 1, browser: 0 });
    expect(checkCores({ run: 'x', browser: true, cores: 2, browserCores: 3 })).toEqual({ command: 2, browser: 3 });
  });
});

describe('the git section of the manifest', () => {
  const git = {
    branch: '{type}/{slug}',
    commit: '{type}: {subject}',
    title: '[{ticket} ]{subject}',
    target: 'develop',
  };

  it('keeps the git section in the config', () => {
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a', git })).git).toEqual(git);
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a' }))).not.toHaveProperty('git');
  });

  it('refuses a git entry that is not a string', () => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, image: 'a', git: { branch: 5 } }))).toThrow(
      '.swarmloop.json: "git.branch" must be a string',
    );
  });

  it('reads a manifest of only the version and git as no environment', async () => {
    const repo = makeRepo({ [SWARMLOOP_FILE]: JSON.stringify({ version: 1, git }) });
    expect(await readEnvironmentConfig(repo)).toBeNull();
  });

  it('still asks for an image or a Dockerfile when the manifest has other keys', () => {
    expect(() => fromSwarmloop(JSON.stringify({ version: 1, git, checks: ['npm test'] }))).toThrow(SwarmloopError);
  });
});

describe('a value that git or docker would read as an option', () => {
  it.each([
    ['a devcontainer Dockerfile', '{"build":{"dockerfile":"--output=/tmp/x"}}'],
    ['a devcontainer context', '{"build":{"dockerfile":"Dockerfile","context":"--remote=/tmp/x"}}'],
    ['a devcontainer image', '{"image":"--help"}'],
  ])('is refused in %s', (_label, text) => {
    expect(() => fromDevcontainer(text, '.devcontainer.json')).toThrow('must not start with "-"');
  });

  it('is refused as the image of the manifest', () => {
    expect(() => fromSwarmloop('{"version":1,"image":"--help"}')).toThrow('must not start with "-"');
  });
});

describe('fromDevcontainer', () => {
  const architecture = { version: 1, has: [], rules: { modules: { review: 'no tool' } } };

  it('carries customizations.swarmloop.architecture through', () => {
    const text = JSON.stringify({ image: 'a', customizations: { swarmloop: { architecture } } });
    expect(fromDevcontainer(text, 'x.json').architecture).toEqual(architecture);
    expect(fromDevcontainer(JSON.stringify({ image: 'a' }), 'x.json')).not.toHaveProperty('architecture');
  });

  it('refuses an invalid architecture section, naming the file and the path', () => {
    const bad = { ...architecture, version: 9 };
    const text = JSON.stringify({ image: 'a', customizations: { swarmloop: { architecture: bad } } });
    expect(() => fromDevcontainer(text, 'x.json')).toThrow(/^x\.json: architecture: .*version/);
  });

  const file = '.devcontainer/devcontainer.json';

  it('reads an image, the create commands and the swarmloop customizations', () => {
    const text = `{
      // the base
      "image": "mcr.microsoft.com/devcontainers/php:8.3",
      "onCreateCommand": "composer install",
      "postCreateCommand": ["npm", "ci", "--prefix", "web app"],
      "customizations": { "swarmloop": { "checks": ["composer test"], "cache": ["/home/sandbox/.composer", "/tmp/no"] } },
    }`;
    expect(fromDevcontainer(text, file)).toEqual({
      source: file,
      image: 'mcr.microsoft.com/devcontainers/php:8.3',
      setup: "composer install && npm ci --prefix 'web app'",
      cache: ['/home/sandbox/.composer'],
      checks: ['composer test'],
    });
  });

  it('reads a build with a context outside the folder', () => {
    const text = JSON.stringify({ build: { dockerfile: 'Dockerfile', context: '..' } });
    expect(fromDevcontainer(text, file)).toMatchObject({ dockerfile: '.devcontainer/Dockerfile', context: '.' });
  });

  it('defaults the build context to the folder of the file', () => {
    expect(fromDevcontainer(JSON.stringify({ dockerFile: 'Dockerfile' }), file)).toMatchObject({
      dockerfile: '.devcontainer/Dockerfile',
      context: '.devcontainer',
    });
  });

  it.each([
    ['features', { image: 'a', features: { 'ghcr.io/devcontainers/features/node:1': {} } }],
    ['compose', { dockerComposeFile: 'compose.yml', service: 'app' }],
    ['no image or build', { name: 'x' }],
    ['a context outside the repository', { build: { dockerfile: 'Dockerfile', context: '../..' } }],
  ])('rejects %s with a clear text', (_name, raw) => {
    expect(() => fromDevcontainer(JSON.stringify(raw), file)).toThrow(SwarmloopError);
  });

  it('accepts empty features', () => {
    expect(fromDevcontainer(JSON.stringify({ image: 'a', features: {} }), file).image).toBe('a');
  });
});

describe('lifecycleCommand', () => {
  it('joins named commands', () => {
    expect(lifecycleCommand({ server: 'npm ci --prefix server', web: ['npm', 'ci'] })).toBe(
      '(npm ci --prefix server) && (npm ci)',
    );
    expect(lifecycleCommand(undefined)).toBe('');
  });
});

describe('stripJsonComments', () => {
  it('keeps comment-like text and commas inside strings', () => {
    const text = '{ "a": "http://x/*y*/", /* note */ "b": "1,}", // end\n }';
    expect(JSON.parse(stripJsonComments(text))).toEqual({ a: 'http://x/*y*/', b: '1,}' });
  });

  it('drops a trailing comma that a comment follows', () => {
    expect(JSON.parse(stripJsonComments('{ "a": [1, 2,], "b": 1, // last\n}'))).toEqual({ a: [1, 2], b: 1 });
  });
});

describe('manifest hosts', () => {
  const swarmloop = (hosts: unknown, extra: object = {}) => JSON.stringify({ version: 1, image: 'a', hosts, ...extra });

  it('reads hosts in both formats', () => {
    const hosts = { setup: ['pub.dev', 'storage.googleapis.com'], agent: ['pub.dev'] };
    expect(fromSwarmloop(swarmloop(hosts)).hosts).toEqual(hosts);
    expect(
      fromDevcontainer(JSON.stringify({ image: 'a', customizations: { swarmloop: { hosts } } }), 'x.json').hosts,
    ).toEqual(hosts);
  });

  it('parses a manifest without hosts to the config it had before', () => {
    expect(fromSwarmloop(JSON.stringify({ version: 1, image: 'a' }))).toEqual({
      source: '.swarmloop.json',
      image: 'a',
      cache: [],
      checks: [],
    });
    expect(fromSwarmloop(swarmloop({}))).not.toHaveProperty('hosts');
    expect(fromSwarmloop(swarmloop({ agent: [] }))).not.toHaveProperty('hosts');
  });

  it('refuses hosts for the agent when only the setup reaches the registries', () => {
    const message = '.swarmloop.json: hosts.agent: is not allowed with "network": "setup"';
    expect(() => fromSwarmloop(swarmloop({ agent: ['pub.dev'] }, { network: 'setup' }))).toThrow(message);
    expect(() =>
      fromDevcontainer(
        JSON.stringify({
          image: 'a',
          customizations: { swarmloop: { network: 'setup', hosts: { agent: ['pub.dev'] } } },
        }),
        'x.json',
      ),
    ).toThrow('x.json: hosts.agent: is not allowed');
    expect(fromSwarmloop(swarmloop({ setup: ['pub.dev'] }, { network: 'setup' })).hosts).toEqual({
      setup: ['pub.dev'],
    });
  });

  it('refuses a malformed hosts value', () => {
    expect(() => fromSwarmloop(swarmloop({ setup: 'pub.dev' }))).toThrow(
      '.swarmloop.json: "hosts.setup" must be an array',
    );
    expect(() =>
      fromDevcontainer(JSON.stringify({ image: 'a', customizations: { swarmloop: { hosts: [] } } }), 'x.json'),
    ).toThrow('x.json: hosts:');
  });

  const read = async (hosts: unknown) => readEnvironmentConfig(makeRepo({ '.swarmloop.json': swarmloop(hosts) }));

  it('accepts a host name', async () => {
    expect((await read({ setup: ['pub.dev'] }))?.hosts).toEqual({ setup: ['pub.dev'] });
  });

  it.each([
    ['https://pub.dev', 'is not a host name'],
    ['pub.dev:443', 'is not a host name'],
    ['pub.dev/x', 'is not a host name'],
    ['*.pub.dev', 'is not a host name'],
    ['Pub.dev', 'is not a host name'],
    ['', 'is not a host name'],
    ['10.0.0.1', 'is a local address'],
    ['localhost', 'is a local address'],
    ['github.com', 'is a code host'],
    ['api.anthropic.com', 'is a model API host'],
  ])('refuses the entry %p with its reason', async (host, reason) => {
    await expect(read({ agent: [host] })).rejects.toThrow(`.swarmloop.json: hosts.agent: ${host} ${reason}`);
  });

  it('refuses the host of the checkout origin, naming each entry', async () => {
    const repo = makeRepo({ '.swarmloop.json': swarmloop({ setup: ['git.corp.example'], agent: ['nodejs.org'] }) });
    await expect(readEnvironmentConfig(repo, 'HEAD', 'git@git.corp.example:team/app.git')).rejects.toThrow(
      '.swarmloop.json: hosts.setup: git.corp.example is a code host; .swarmloop.json: hosts.agent: nodejs.org is setup-only',
    );
  });

  it('reads hosts from the committed revision only', async () => {
    const repo = makeRepo({ '.swarmloop.json': swarmloop({ setup: ['pub.dev'] }) });
    writeFiles(repo, { '.swarmloop.json': swarmloop({ setup: ['pub.dev', 'evil.example'] }) });
    expect((await readEnvironmentConfig(repo))?.hosts).toEqual({ setup: ['pub.dev'] });
  });
});

describe('readEnvironmentConfig', () => {
  it('prefers .swarmloop.json, then devcontainer, and reads committed files only', async () => {
    const repo = makeRepo({
      [DEVCONTAINER_FILES[0] ?? '']: JSON.stringify({ image: 'from-devcontainer' }),
    });
    expect((await readEnvironmentConfig(repo))?.image).toBe('from-devcontainer');
    writeFiles(repo, { [SWARMLOOP_FILE]: JSON.stringify({ version: 1, image: 'not-committed' }) });
    expect((await readEnvironmentConfig(repo))?.image).toBe('from-devcontainer');
  });

  it('returns null without either file', async () => {
    expect(await readEnvironmentConfig(makeRepo())).toBeNull();
  });

  it('does not treat an invalid revision as a repository without checks', async () => {
    await expect(readEnvironmentConfig(makeRepo(), 'missing-revision')).rejects.toThrow(
      'Cannot read project environment',
    );
  });
});

describe('isEnvironmentFile', () => {
  it.each([
    ['.swarmloop.json', true],
    ['.swarmloop/Dockerfile', true],
    ['demo/.swarmloop/Dockerfile', true],
    ['demo/.swarmloop.json', true],
    ['.devcontainer/devcontainer.json', true],
    ['.devcontainer.json', true],
    ['src/app.ts', false],
    ['other/.swarmloop.json', false],
    ['.swarmloop-notes.md', false],
  ])('%s: %s', (path, expected) => {
    expect(isEnvironmentFile('demo', path)).toBe(expected);
  });

  it('counts the Dockerfile the environment builds, wherever it is', () => {
    expect(isEnvironmentFile('demo', 'demo/.devcontainer/Dockerfile', '.devcontainer/Dockerfile')).toBe(true);
    expect(isEnvironmentFile('demo', '.devcontainer/Dockerfile')).toBe(false);
  });
});
