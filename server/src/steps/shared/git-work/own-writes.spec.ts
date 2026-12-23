import { mkdirSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { foreignPaths } from './own-writes';

const HTML = '<h1>Home</h1>';
const PAGE = 'docs/home.html';

async function tree(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-own-writes-'));
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, PAGE), HTML);
  return root;
}

describe('foreignPaths', () => {
  it('does not count a planned path that holds the stored content', async () => {
    const own = new Map([[PAGE, HTML]]);
    expect(await foreignPaths(await tree(), [PAGE], own)).toEqual([]);
  });

  it('counts a planned path that holds other content', async () => {
    const own = new Map([[PAGE, '<h1>Other</h1>']]);
    expect(await foreignPaths(await tree(), [PAGE], own)).toEqual([PAGE]);
  });

  it('counts a planned path whose file is missing', async () => {
    const own = new Map([['docs/about.html', HTML]]);
    expect(await foreignPaths(await tree(), ['docs/about.html'], own)).toEqual(['docs/about.html']);
  });

  it('counts a path the run did not write', async () => {
    const own = new Map([[PAGE, HTML]]);
    expect(await foreignPaths(await tree(), [PAGE, 'src/stray.ts'], own)).toEqual(['src/stray.ts']);
  });
});
