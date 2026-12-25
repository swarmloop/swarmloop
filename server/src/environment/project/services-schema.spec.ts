import { servicesSchema } from './services-schema';

const commit = 'a'.repeat(40);

function messages(services: unknown): string[] {
  const checked = servicesSchema.validate(services, { abortEarly: false });
  return checked.error?.details.map((detail) => detail.message) ?? [];
}

describe('servicesSchema', () => {
  it('accepts a compose file with a use entry of every field', () => {
    const services = {
      compose: 'docker/compose.yaml',
      use: { db: {}, legacy: { code: '/var/www', clock: true, repository: 'legacy', commit } },
    };
    expect(messages(services)).toEqual([]);
  });

  it('accepts a use entry with only a code path, or only the clock', () => {
    expect(messages({ compose: 'compose.yaml', use: { a: { code: '/srv/app' }, b: { clock: false } } })).toEqual([]);
  });

  it.each([
    ['an absolute compose path', { compose: '/srv/compose.yaml', use: { db: {} } }, '"services.compose"'],
    ['a compose path with ..', { compose: '../compose.yaml', use: { db: {} } }, '"services.compose"'],
    ['no compose path', { use: { db: {} } }, '"compose" is required'],
    ['no use', { compose: 'compose.yaml' }, '"use" is required'],
    ['an empty use', { compose: 'compose.yaml', use: {} }, '"services.use" must name at least one service'],
    [
      'a use key that is not a service name',
      { compose: 'compose.yaml', use: { Db: {} } },
      '"use.Db" is not a service name',
    ],
    [
      'a use key that starts with a digit',
      { compose: 'compose.yaml', use: { '1db': {} } },
      '"use.1db" is not a service name',
    ],
    [
      'a relative code path',
      { compose: 'compose.yaml', use: { db: { code: 'srv/app' } } },
      '"code" must be an absolute path inside the service',
    ],
    [
      'a code path with a space',
      { compose: 'compose.yaml', use: { db: { code: '/srv/my app' } } },
      '"code" must be an absolute path inside the service',
    ],
    [
      'a code path with a comma',
      { compose: 'compose.yaml', use: { db: { code: '/srv,type=bind' } } },
      '"code" must be an absolute path inside the service',
    ],
    [
      'a code path that is not normal',
      { compose: 'compose.yaml', use: { db: { code: '/srv/../etc' } } },
      '"code" must be an absolute path inside the service',
    ],
    [
      'a repository without a commit',
      { compose: 'compose.yaml', use: { db: { repository: 'legacy' } } },
      '"use.db" needs "repository" and "commit" together',
    ],
    [
      'a commit without a repository',
      { compose: 'compose.yaml', use: { db: { commit } } },
      '"use.db" needs "repository" and "commit" together',
    ],
    [
      'a short commit',
      { compose: 'compose.yaml', use: { db: { repository: 'legacy', commit: 'abc' } } },
      '"use.db.commit" must be a full 40-character commit id',
    ],
    [
      'an unknown key in a use entry',
      { compose: 'compose.yaml', use: { db: { port: 5432 } } },
      '"use.db.port" is not allowed',
    ],
    ['an old field', { compose: 'compose.yaml', use: { db: {} }, services: [] }, '"services" is not allowed'],
  ])('refuses %s, and names the field', (_label, services, message) => {
    expect(messages(services).join('\n')).toContain(message);
  });
});
