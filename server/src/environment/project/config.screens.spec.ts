import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromSwarmloop } from './config';
import { screenSchemes } from './sections/screens-schema';

describe('screens and design of the manifest', () => {
  const page = { name: 'home', path: '/', sizes: [{ width: 1440, height: 900 }] };
  const screens = { serve: 'npm start', url: 'http://localhost:3000', pages: [page] };
  const manifest = (extra: object) => JSON.stringify({ version: 1, image: 'a', ...extra });

  it('reads screens with sign-in, fonts and hosts, and fills the design defaults', () => {
    const config = fromSwarmloop(
      manifest({
        screens: {
          ...screens,
          signIn: { page: '/login', fields: { '#user': 'test' }, submit: '#go' },
          fonts: ['fonts/a.woff2'],
          hosts: ['fonts.example.com'],
        },
      }),
    );
    expect(config.screens?.pages).toEqual([page]);
    expect(config.screens?.signIn).toEqual({ page: '/login', fields: { '#user': 'test' }, submit: '#go' });
    expect(config.design).toEqual({ rules: 'DESIGN.md', approval: 'person', tolerance: 0.1 });
  });

  it('reads a screens build, and gives none when the manifest names none', () => {
    const built = fromSwarmloop(manifest({ screens: { ...screens, build: 'npm run build' } }));
    expect(built.screens?.build).toBe('npm run build');
    const plain = fromSwarmloop(manifest({ screens }));
    expect(plain.screens).not.toHaveProperty('build');
  });

  it('reads the schemes of the screens, and gives light alone when the manifest names none', () => {
    const both = fromSwarmloop(manifest({ screens: { ...screens, schemes: ['light', 'dark'] } }));
    expect(screenSchemes(both.screens)).toEqual(['light', 'dark']);
    const plain = fromSwarmloop(manifest({ screens }));
    expect(screenSchemes(plain.screens)).toEqual(['light']);
    expect(screenSchemes(undefined)).toEqual(['light']);
  });

  it('reads the answers a page states, a refusal status or empty', () => {
    const answers = [
      { method: 'GET', path: '/api/x?page=2', status: 403 },
      { method: 'GET', path: '/api/runs', status: 'empty' },
    ];
    const config = fromSwarmloop(manifest({ screens: { ...screens, pages: [{ ...page, answers }] } }));
    expect(config.screens?.pages[0]?.answers).toEqual(answers);
  });

  it('reads a sign-in command', () => {
    const config = fromSwarmloop(manifest({ screens: { ...screens, signIn: { command: 'node login.js' } } }));
    expect(config.screens?.signIn).toEqual({ command: 'node login.js' });
  });

  it('keeps the given design values and fills the rest', () => {
    const config = fromSwarmloop(manifest({ design: { approval: 'agent', mockups: 'mocks/' } }));
    expect(config.design).toEqual({ rules: 'DESIGN.md', approval: 'agent', tolerance: 0.1 });
  });

  it('reads compare and tolerance and keeps them', () => {
    const config = fromSwarmloop(manifest({ design: { compare: 'eye', tolerance: 2 } }));
    expect(config.design).toEqual({ rules: 'DESIGN.md', approval: 'person', compare: 'eye', tolerance: 2 });
  });

  it('allows design without screens', () => {
    const config = fromSwarmloop(manifest({ design: { rules: 'docs/DESIGN.md' } }));
    expect(config.screens).toBeUndefined();
    expect(config.design?.rules).toBe('docs/DESIGN.md');
  });

  it('gives neither screens nor design when the manifest names none', () => {
    const config = fromSwarmloop(manifest({}));
    expect(config).not.toHaveProperty('screens');
    expect(config).not.toHaveProperty('design');
  });

  it.each([
    ['a page without sizes', { pages: [{ ...page, sizes: undefined }] }, '"screens.pages[0].sizes" is required'],
    [
      'a page with no size',
      { pages: [{ ...page, sizes: [] }] },
      '"screens.pages[0].sizes" must contain at least 1 items',
    ],
    [
      'a size of zero',
      { pages: [{ ...page, sizes: [{ width: 0, height: 9 }] }] },
      '"screens.pages[0].sizes[0].width" must be greater than or equal to 1',
    ],
    [
      'a page that still has paths',
      { pages: [{ ...page, paths: ['src/'] }] },
      '"screens.pages[0].paths" is not allowed',
    ],
    ['a name that is not a slug', { pages: [{ ...page, name: 'Home Page' }] }, 'file-name-safe slug'],
    ['a path without a slash', { pages: [{ ...page, path: 'home' }] }, '"path" must start with "/"'],
    [
      'a stated answer with a status below 400',
      { pages: [{ ...page, answers: [{ method: 'GET', path: '/api/x', status: 200 }] }] },
      '"status" must be an integer from 400 to 599, or "empty"',
    ],
    [
      'a stated answer with a status that is not a number',
      { pages: [{ ...page, answers: [{ method: 'GET', path: '/api/x', status: '403' }] }] },
      '"status" must be an integer from 400 to 599, or "empty"',
    ],
    [
      'a stated answer with a lower-case method',
      { pages: [{ ...page, answers: [{ method: 'get', path: '/api/x', status: 403 }] }] },
      '"method" must be an upper-case HTTP method',
    ],
    [
      'a stated answer with a path without a slash',
      { pages: [{ ...page, answers: [{ method: 'GET', path: 'api/x', status: 'empty' }] }] },
      '"path" must start with "/"',
    ],
    ['no pages', { pages: [] }, '"screens.pages" must contain at least 1 items'],
    ['an empty build', { build: '' }, '"screens.build" is not allowed to be empty'],
    ['a scheme that is not light or dark', { schemes: ['sepia'] }, '"screens.schemes[0]" must be one of [light, dark]'],
    ['no schemes', { schemes: [] }, '"screens.schemes" must contain at least 1 items'],
    ['a repeated scheme', { schemes: ['dark', 'dark'] }, 'contains a duplicate value'],
    ['no serve command', { serve: undefined }, '"screens.serve" is required'],
    ['a font outside the repository', { fonts: ['../x.woff2'] }, '"fonts" must be a path inside the repository'],
  ])('refuses screens with %s', (_label, change, message) => {
    expect(() => fromSwarmloop(manifest({ screens: { ...screens, ...change } }))).toThrow(message);
  });

  it.each([
    ['an unknown approval', { approval: 'robot' }, '"design.approval" must be one of [person, planner, agent]'],
    [
      'rules that leave the repository',
      { rules: '../DESIGN.md' },
      '"design.rules" must be a path inside the repository',
    ],
    ['a compare that is not pixels or eye', { compare: 'ear' }, '"design.compare" must be one of [pixels, eye]'],
    ['a tolerance below 0', { tolerance: -1 }, '"design.tolerance" must be greater than or equal to 0'],
    ['a tolerance above 100', { tolerance: 101 }, '"design.tolerance" must be less than or equal to 100'],
    ['an absolute mockups folder', { mockups: '/tmp/m' }, '"design.mockups" must be a path inside the repository'],
  ])('refuses a design with %s', (_label, design, message) => {
    expect(() => fromSwarmloop(manifest({ design }))).toThrow(message);
  });

  it("accepts the repository's own .swarmloop.json with its main pages", () => {
    const own = readFileSync(join(__dirname, '../../../../.swarmloop.json'), 'utf8');
    const rawPages = (JSON.parse(own) as { screens: { pages: { name: string }[] } }).screens.pages;
    expect(rawPages.map((p) => [p.name, 'paths' in p])).toEqual([
      ['overview', false],
      ['runs', false],
      ['backlogs', false],
      ['run', false],
      ['run-failed', false],
      ['run-pictures', false],
      ['stats', false],
      ['stats-checks', false],
      ['settings', false],
    ]);
    const config = fromSwarmloop(own);
    expect(config.screens?.url).toBe('http://localhost:3921');
    for (const part of [
      'cd dashboard',
      'SWARMLOOP_API_URL=',
      'SWARMLOOP_SOCKET_URL=',
      'SWARMLOOP_PUBLIC_URL=',
      'npx next build',
    ]) {
      expect(config.screens?.build).toContain(part);
    }
    expect(config.screens?.serve).not.toContain('next build');
    expect(config.screens?.serve).toContain('dashboard/test/fixture-api.ts 3922');
    expect(config.screens?.serve).toContain('npx next start -p 3921');
    const sizes = [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ];
    expect(config.screens?.pages.map((p) => ({ name: p.name, path: p.path, sizes: p.sizes }))).toEqual([
      { name: 'overview', path: '/', sizes },
      { name: 'runs', path: '/runs', sizes },
      { name: 'backlogs', path: '/backlogs/swarmloop', sizes },
      { name: 'run', path: '/runs/run-working', sizes },
      { name: 'run-failed', path: '/runs/run-failed?tab=status', sizes },
      { name: 'run-pictures', path: '/runs/run-pictures?tab=planner', sizes },
      { name: 'stats', path: '/stats', sizes },
      { name: 'stats-checks', path: '/stats/checks?in=swarmloop', sizes },
      { name: 'settings', path: '/settings', sizes },
    ]);
    expect(config.design).toEqual({ rules: 'DESIGN.md', approval: 'person', tolerance: 0.1 });
  });
});
