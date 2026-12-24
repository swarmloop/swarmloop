import { servicesSchema } from './services-schema';

const build = { repository: 'legacy', commit: 'a'.repeat(40), dockerfile: 'docker/Dockerfile', context: '.' };

function messages(services: unknown): string[] {
  const checked = servicesSchema.validate(services, { abortEarly: false });
  return checked.error?.details.map((detail) => detail.message) ?? [];
}

describe('servicesSchema', () => {
  it('accepts an image service with every optional field', () => {
    const services = [
      { name: 'db', image: 'postgres:16', env: { POSTGRES_PASSWORD: '' }, port: 5432 },
      {
        name: 'web',
        image: 'nginx',
        command: ['nginx', '-g', 'daemon off;'],
        port: 80,
        after: ['db'],
        code: '/var/www',
        clock: true,
      },
    ];
    expect(messages(services)).toEqual([]);
  });

  it('accepts a build service whose code comes from the commit', () => {
    const services = [{ name: 'legacy', build, codeFrom: 'commit', code: '/srv/app', install: 'composer install' }];
    expect(messages(services)).toEqual([]);
  });

  it('refuses a service that starts after one the list lacks', () => {
    expect(messages([{ name: 'web', image: 'nginx', after: ['db'] }])).toEqual([
      '"services": web starts after db, which is not a service of the list',
    ]);
  });

  it('refuses a cycle of after, and names its path', () => {
    const services = [
      { name: 'a', image: 'x', after: ['b'] },
      { name: 'b', image: 'x', after: ['a'] },
    ];
    expect(messages(services)).toEqual(['"services": "after" makes a cycle: a -> b -> a']);
  });

  it('refuses a service that starts after itself', () => {
    expect(messages([{ name: 'a', image: 'x', after: ['a'] }])).toEqual(['"services": "after" makes a cycle: a -> a']);
  });

  it('refuses two services of one name', () => {
    const found = messages([
      { name: 'db', image: 'x' },
      { name: 'db', image: 'y' },
    ]);
    expect(found).toContain('"services" has the name db twice');
  });

  it('refuses image and build together, and neither', () => {
    expect(messages([{ name: 'a', image: 'x', build }])).toEqual([
      '"[0]" must have either "image" or "build", not both',
    ]);
    expect(messages([{ name: 'a' }])).toEqual(['"[0]" must have either "image" or "build"']);
  });

  it('refuses codeFrom commit without build or without code', () => {
    expect(messages([{ name: 'a', image: 'x', codeFrom: 'commit', code: '/srv' }])).toEqual([
      '"[0].build" is required with "codeFrom": "commit"',
    ]);
    expect(messages([{ name: 'a', build, codeFrom: 'commit' }])).toEqual([
      '"[0].code" is required with "codeFrom": "commit"',
    ]);
  });

  it('refuses install without codeFrom commit', () => {
    expect(messages([{ name: 'a', image: 'x', install: 'make' }])).toEqual([
      '"[0].install" is only for a service with "codeFrom": "commit"',
    ]);
    expect(messages([{ name: 'a', image: 'x', codeFrom: 'image', install: 'make' }])).toEqual([
      '"[0].install" is only for a service with "codeFrom": "commit"',
    ]);
  });

  it.each([
    [
      'a short commit',
      { name: 'a', build: { ...build, commit: 'abc' } },
      '"[0].build.commit" must be a full 40-character commit id',
    ],
    [
      'a build path outside the repository',
      { name: 'a', build: { ...build, context: '../x' } },
      '"build.context" must be a path inside the repository',
    ],
    [
      'a relative code path',
      { name: 'a', image: 'x', code: 'srv/app' },
      '"code" must be an absolute path inside the service',
    ],
    ['a port of 0', { name: 'a', image: 'x', port: 0 }, '"[0].port" must be greater than or equal to 1'],
    ['an unknown key', { name: 'a', image: 'x', ports: [80] }, '"[0].ports" is not allowed'],
    ['an image that starts with a dash', { name: 'a', image: '--rm' }, '"[0].image" must not start with "-"'],
    [
      'a name that is not a label',
      { name: '1db', image: 'x' },
      '"[0].name" must be 1 to 31 characters: lowercase letters, digits and "-", starting with a letter',
    ],
  ])('refuses %s', (_label, service, message) => {
    expect(messages([service])).toEqual([message]);
  });
});
