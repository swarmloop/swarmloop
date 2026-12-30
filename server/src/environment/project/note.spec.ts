import { environmentNote, withEnvironment } from './note';
import type { EnvironmentRecord } from './types';

const record: EnvironmentRecord = {
  repo: 'shop',
  image: 'swarmloop-env-shop:0123456789ab',
  config: { source: '.swarmloop.json', setup: 'npm ci', cache: [], checks: ['npm test', 'npm run lint'] },
};

describe('environmentNote', () => {
  it('names the image, checks and task-scoped CI changes', () => {
    const note = environmentNote(record);
    expect(note).toContain('swarmloop-env-shop:0123456789ab from .swarmloop.json of shop');
    expect(note).toContain('- `npm test`\n- `npm run lint`');
    expect(note).toContain('CI configuration may be changed when required by the task.');
    expect(note).not.toContain('the commit refuses it');
    expect(note).not.toContain('setup `npm ci` failed');
    expect(note).toContain('run the setup again: `npm ci`');
  });

  it('lists the checks as the checks step own work, left to it except a check that came back red', () => {
    const note = environmentNote(record);
    expect(note).toContain(
      'The checks step runs these right after your turn, so leave them to it, except a check that came back red:\n- `npm test`\n- `npm run lint`',
    );
  });

  it('says that the server runs every declared check after the implement-improve pass', () => {
    const note = environmentNote(record);
    expect(note).toContain(
      'The server runs every declared check after the implement-improve pass, before code review;',
    );
  });

  it('says that the checks step runs none when the repository names none', () => {
    expect(environmentNote({ ...record, config: { ...record.config, checks: [] } })).toContain(
      'The repository names no checks, so the checks step runs none; CI on the pushed branch is the first full check.',
    );
  });

  it('tells the agent nothing about when to run checks, with checks and with none', () => {
    const none = { ...record, config: { ...record.config, checks: [] } };
    for (const note of [environmentNote(record), environmentNote(none)]) {
      for (const phrase of [
        'Run these checks',
        'before your final summary',
        'Run the full checks',
        'narrowest command',
        'run them again',
        'run the failing command',
        'already ran',
        'Run only the spec files',
      ]) {
        expect(note).not.toContain(phrase);
      }
    }
  });

  it('passes on a failed setup with its last lines', () => {
    const note = environmentNote({
      ...record,
      setup: { command: 'npm ci', image: 'x', exitCode: 1, tail: 'npm ERR! lockfile out of date\n' },
    });
    expect(note).toContain('The setup `npm ci` failed with exit 1.');
    expect(note).toContain('npm ERR! lockfile out of date');
  });
});

describe('environmentNote with the registries kept to the setup', () => {
  it('tells the agent it cannot install packages and not to rerun the setup', () => {
    const note = environmentNote({ ...record, config: { ...record.config, network: 'setup' } });
    expect(note).toContain('package registries are not reachable');
    expect(note).not.toContain('run the setup again');
    expect(note).not.toContain('Package registries are reachable');
  });
});

describe('environmentNote does not invite the agent to run checks', () => {
  const capability = {
    registries:
      "The project's toolchain and its package manager are ready. Package registries are reachable, so you can add or update a dependency;",
    setup:
      "The project's toolchain is ready: the setup installed the dependencies; package registries are not reachable,",
  };
  const withChecks = (network: 'registries' | 'setup', checks: string[]): EnvironmentRecord => ({
    ...record,
    config: { ...record.config, network, checks },
  });

  it.each(['registries', 'setup'] as const)(
    'says what the container can do, with %s, with checks and with none',
    (network) => {
      for (const checks of [['npm test', 'npm run lint'], []]) {
        const note = environmentNote(withChecks(network, checks));
        expect(note).toContain(capability[network]);
        expect(note).toContain('In the summary, name the tests you ran and their result.');
        for (const phrase of ['You may run any command', 'build, lint, type check', 'name the checks you ran']) {
          expect(note).not.toContain(phrase);
        }
      }
    },
  );

  it.each(['registries', 'setup'] as const)('leaves the checks to the checks step, with %s', (network) => {
    const note = environmentNote(withChecks(network, ['npm test', 'npm run lint']));
    expect(note).toContain('leave them to it, except a check that came back red:\n- `npm test`\n- `npm run lint`');
    expect(environmentNote(withChecks(network, []))).toContain('so the checks step runs none');
  });
});

describe('environmentNote says which version each part is', () => {
  const withServices = (network: 'registries' | 'setup'): EnvironmentRecord => ({
    ...record,
    config: { ...record.config, network, services: { compose: 'compose.yaml', use: { db: {} } } },
  });

  it.each(['registries', 'setup'] as const)('names the base, the last commit and the tree, with %s', (network) => {
    const note = environmentNote({ ...record, config: { ...record.config, network } });
    expect(note).toContain(
      "The image, setup, check commands, network and caches are those of the run's base, not of your edits.",
    );
    expect(note).toContain(
      'The checks step takes the image, the Dockerfile, the services and `screens` from the tree as it is, with your uncommitted edits',
    );
    expect(note).toContain('A render you ask for reads `screens` from the tree at the moment you ask.');
    expect(note).not.toContain('run beside you');
    expect(note).toContain('There is no Docker, no database or other service, and no other network.');
  });

  it.each(['registries', 'setup'] as const)(
    'says a launch that starts no services does not have them beside it, with %s',
    (network) => {
      const note = environmentNote(withServices(network), false);
      expect(note).toContain(
        "The project's services (db) are not started for this launch, so they are not running beside you.",
      );
      expect(note).not.toContain('These services run beside you');
      expect(note).not.toContain('no database or other service');
      expect(note).toContain('There is no Docker, and no other network.');
    },
  );

  it.each(['registries', 'setup'] as const)('names the services beside the agent, with %s', (network) => {
    const note = environmentNote(withServices(network));
    expect(note).toContain(
      "These services run beside you with the base's settings and the files at the last commit: db. Your own edits of them are first tried by the checks.",
    );
    expect(note).toContain('There is no Docker, and no other network.');
    expect(note).not.toContain('no database or other service');
  });
});

describe('withEnvironment', () => {
  it('preserves explicit task restrictions instead of deleting matching sentences', () => {
    const prompt = 'Task: update docs. Do not run tests. Do not change CI configuration.';
    const text = withEnvironment(prompt, environmentNote(record));
    expect(text.startsWith(prompt)).toBe(true);
    expect(text).not.toContain('Preserve explicit restrictions');
    expect(text).not.toContain('A sandbox test ban');
  });

  it('names the hosts of the manifest besides the registries, and only for an agent that has registries', () => {
    const withHosts = (config: object): EnvironmentRecord => ({
      ...record,
      config: { ...record.config, hosts: { agent: ['pub.dev', 'storage.googleapis.com'] }, ...config },
    });
    expect(environmentNote(withHosts({}))).toContain(
      'Package registries are reachable, and so are these hosts: pub.dev, storage.googleapis.com, so you can add or update a dependency;',
    );
    expect(environmentNote(withHosts({ hosts: { setup: ['pub.dev'] } }))).toBe(environmentNote(record));
  });
});
