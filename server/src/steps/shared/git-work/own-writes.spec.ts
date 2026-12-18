import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { foreignPaths, ownWrites, picturedDrawings } from './own-writes';

const base: EnvironmentConfig = { source: '.swarmloop.json', cache: [], checks: [] };
const environment = (mockups?: string): EnvironmentConfig =>
  mockups ? { ...base, design: { rules: 'DESIGN.md', approval: 'person', mockups } } : base;

const home = { screen: 'home', change: 'new', html: '<h1>Home</h1>' } as const;

describe('ownWrites', () => {
  it('puts a drawn mockup in the default mockups folder with its stored HTML', () => {
    expect([...ownWrites(environment(), [home])]).toEqual([['design/mockups/home.html', '<h1>Home</h1>']]);
  });

  it('puts it in the mockups folder the project names', () => {
    expect([...ownWrites(environment('docs/ui/'), [home])]).toEqual([['docs/ui/home.html', '<h1>Home</h1>']]);
  });

  it('puts the removal of the committed HTML of a page with an approved picture among the writes, as no content', () => {
    expect([...ownWrites(environment(), [], ['settings'])]).toEqual([['design/mockups/settings.html', null]]);
  });

  it('puts the removal of a mockup the plan names as removed among the writes, as no content', () => {
    const removed = { screen: 'backlogs-panel', change: 'removed' } as const;
    expect([...ownWrites(environment(), [removed])]).toEqual([['design/mockups/backlogs-panel.html', null]]);
  });

  it('keeps the latest entry of a screen: a drawn mockup that a later visit removes ends as a removal', () => {
    expect([...ownWrites(environment(), [home, { screen: 'home', change: 'removed' }])]).toEqual([
      ['design/mockups/home.html', null],
    ]);
  });

  it('has no writes without an environment', () => {
    expect(ownWrites(undefined, [home]).size).toBe(0);
  });
});

describe('picturedDrawings', () => {
  it('names the mockup path of a pictured page a plan visit drew, in the folder the project names', () => {
    const writes = { mockups: [home], pictured: ['home', 'home'] };
    expect(picturedDrawings(environment(), writes)).toEqual(['design/mockups/home.html']);
    expect(picturedDrawings(environment('docs/ui/'), writes)).toEqual(['docs/ui/home.html']);
  });

  it('names no pictured page that no plan drew and no drawn page that is not pictured', () => {
    expect(picturedDrawings(environment(), { mockups: [home], pictured: ['settings'] })).toEqual([]);
    expect(picturedDrawings(environment(), { mockups: [], pictured: ['home'] })).toEqual([]);
  });

  it('names nothing without an environment', () => {
    expect(picturedDrawings(undefined, { mockups: [home], pictured: ['home'] })).toEqual([]);
  });
});

describe('foreignPaths', () => {
  async function tree(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-own-writes-'));
    mkdirSync(join(root, 'design', 'mockups'), { recursive: true });
    writeFileSync(join(root, 'design', 'mockups', 'home.html'), home.html);
    return root;
  }

  it('does not count a planned path that holds the stored HTML', async () => {
    const own = ownWrites(environment(), [home]);
    expect(await foreignPaths(await tree(), ['design/mockups/home.html'], own)).toEqual([]);
  });

  it('counts a planned path that holds other content', async () => {
    const own = ownWrites(environment(), [{ ...home, html: '<h1>Other</h1>' }]);
    expect(await foreignPaths(await tree(), ['design/mockups/home.html'], own)).toEqual(['design/mockups/home.html']);
  });

  it('counts a planned path whose file is missing', async () => {
    const own = ownWrites(environment(), [{ ...home, screen: 'about' }]);
    expect(await foreignPaths(await tree(), ['design/mockups/about.html'], own)).toEqual(['design/mockups/about.html']);
  });

  it('counts the last of several drawings of a screen as own and an earlier one as foreign', async () => {
    const path = ['design/mockups/home.html'];
    const redrawn = ownWrites(environment(), [{ ...home, html: '<h1>Draft</h1>' }, home]);
    expect(await foreignPaths(await tree(), path, redrawn)).toEqual([]);
    const outdated = ownWrites(environment(), [home, { ...home, html: '<h1>Wider</h1>' }]);
    expect(await foreignPaths(await tree(), path, outdated)).toEqual(path);
  });

  it('counts the deletion of a pictured page as own, and an edited HTML of it or the deletion of another page as foreign', async () => {
    const own = ownWrites(environment(), [], ['home']);
    const path = 'design/mockups/home.html';
    expect(await foreignPaths(await tree(), ['design/mockups/gone.html'], own)).toEqual(['design/mockups/gone.html']);
    const removed = await tree();
    rmSync(join(removed, path));
    expect(await foreignPaths(removed, [path], own)).toEqual([]);
    expect(await foreignPaths(await tree(), [path], own)).toEqual([path]);
    const other = await tree();
    rmSync(join(other, path));
    expect(await foreignPaths(other, [path], ownWrites(environment(), [], ['about']))).toEqual([path]);
  });

  it('counts the removal of a mockup the plan names as removed as own, and the same path still holding HTML as foreign', async () => {
    const own = ownWrites(environment(), [{ screen: 'home', change: 'removed' }]);
    const path = 'design/mockups/home.html';
    const removed = await tree();
    rmSync(join(removed, path));
    expect(await foreignPaths(removed, [path], own)).toEqual([]);
    expect(await foreignPaths(await tree(), [path], own)).toEqual([path]);
  });

  it('counts a path the plan did not write', async () => {
    const own = ownWrites(environment(), [home]);
    expect(await foreignPaths(await tree(), ['design/mockups/home.html', 'src/stray.ts'], own)).toEqual([
      'src/stray.ts',
    ]);
  });
});
