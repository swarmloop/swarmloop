import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { PlanMockup } from '../../agent-result/definitions/plan/plan';
import { RequiredCheckFailed } from '../../environment/project/environments';
import { git, repoTemplate } from '../../testing/git-fixture';
import { checkMockupsFolder } from './mockups-check';

const MANIFEST = JSON.stringify({
  version: 1,
  image: 'node:22',
  screens: {
    serve: 'npm start',
    url: 'http://localhost:3000',
    pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
  },
});

const copy = repoTemplate(({ clone }) => {
  git(clone, ['config', 'user.email', 'dev@example.com']);
  git(clone, ['config', 'user.name', 'Dev']);
  mkdirSync(join(clone, 'design', 'mockups'), { recursive: true });
  writeFileSync(join(clone, '.swarmloop.json'), MANIFEST);
  writeFileSync(join(clone, 'design', 'mockups', 'overview.html'), '<h1>Approved</h1>');
  writeFileSync(join(clone, 'design', 'mockups', 'run.html'), '<h1>Run</h1>');
  git(clone, ['add', '.']);
  git(clone, ['commit', '-m', 'init']);
});

async function tree(): Promise<{ tree: string; mounts: { hostPath: string; containerPath: string }[] }> {
  const root = await mkdtemp(join(tmpdir(), 'swarmloop-mockups-check-'));
  const { clone } = copy(root, 'billing-api');
  git(clone, ['switch', '-c', 'feature']);
  return { tree: clone, mounts: [{ hostPath: clone, containerPath: '/work/billing-api' }] };
}

const write = (tree: string, path: string, text: string): void => {
  mkdirSync(join(tree, path, '..'), { recursive: true });
  writeFileSync(join(tree, path), text);
};

const drawn = (screen: string, html: string): PlanMockup => ({ screen, change: 'redesign', html });

describe('checkMockupsFolder', () => {
  it('names a committed mockup that was changed by hand and the repository', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Edited</h1>');
    const error = await checkMockupsFolder(mounts, null, []).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequiredCheckFailed);
    expect((error as RequiredCheckFailed).message).toContain('billing-api');
    expect((error as RequiredCheckFailed).message).toContain('design/mockups/overview.html');
    expect((error as RequiredCheckFailed).message).toContain('only a plan writes the mockups folder');
    expect((error as RequiredCheckFailed).message).toContain('change: removed');
    expect((error as RequiredCheckFailed).failed).toEqual([
      { repo: 'billing-api', command: 'mockups', tail: 'design/mockups/overview.html' },
    ]);
  });

  it('names a committed mockup that was deleted, and a new one nobody planned', async () => {
    const { tree: path, mounts } = await tree();
    rmSync(join(path, 'design', 'mockups', 'run.html'));
    write(path, 'design/mockups/stray.html', '<h1>Stray</h1>');
    const error = (await checkMockupsFolder(mounts, null, []).catch(
      (caught: unknown) => caught,
    )) as RequiredCheckFailed;
    expect(error.failed[0]?.tail.split('\n').sort()).toEqual(['design/mockups/run.html', 'design/mockups/stray.html']);
  });

  it('names a mockup the branch committed by hand', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Committed</h1>');
    git(path, ['commit', '-am', 'hand', '--author', 'A <a@b.c>']);
    await expect(checkMockupsFolder(mounts, null, [])).rejects.toThrow('design/mockups/overview.html');
  });

  it('passes a mockup that holds the HTML the plan stored', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Drawn</h1>');
    await expect(
      checkMockupsFolder(mounts, null, [drawn('overview', '<h1>Old</h1>'), drawn('overview', '<h1>Drawn</h1>')]),
    ).resolves.toBeUndefined();
  });

  it('names a planned mockup that holds other content than the plan stored', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Hand edit</h1>');
    await expect(checkMockupsFolder(mounts, null, [drawn('overview', '<h1>Drawn</h1>')])).rejects.toThrow(
      'design/mockups/overview.html',
    );
  });

  it('ignores a change outside the mockups folder and an unchanged folder', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'src/page.ts', 'export const page = 1;\n');
    await expect(checkMockupsFolder(mounts, null, [])).resolves.toBeUndefined();
  });

  it('checks nothing in a tree without screens', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Edited</h1>');
    git(path, ['rm', '-q', '--cached', '.swarmloop.json']);
    git(path, ['commit', '-m', 'no manifest', '--author', 'A <a@b.c>']);
    rmSync(join(path, '.swarmloop.json'));
    await expect(checkMockupsFolder(mounts, null, [])).resolves.toBeUndefined();
  });

  it('checks nothing when the prompt names a base that does not exist', async () => {
    const { tree: path, mounts } = await tree();
    write(path, 'design/mockups/overview.html', '<h1>Edited</h1>');
    await expect(checkMockupsFolder(mounts, 'branch: missing', [])).resolves.toBeUndefined();
  });

  it('accepts the removal of the HTML of a page with an approved picture, and no other change of the folder', async () => {
    const { tree: path, mounts } = await tree();
    rmSync(join(path, 'design', 'mockups', 'overview.html'));
    await expect(checkMockupsFolder(mounts, null, [], ['overview'])).resolves.toBeUndefined();
    await expect(checkMockupsFolder(mounts, null, [], [])).rejects.toThrow('design/mockups/overview.html');
    write(path, 'design/mockups/run.html', '<h1>Hand edit</h1>');
    await expect(checkMockupsFolder(mounts, null, [], ['overview'])).rejects.toThrow('design/mockups/run.html');
    write(path, 'design/mockups/overview.html', '<h1>Hand edit</h1>');
    await expect(checkMockupsFolder(mounts, null, [], ['overview'])).rejects.toThrow('design/mockups/overview.html');
  });

  it('accepts the removal of a committed mockup the plan names as removed, and no other change of the folder', async () => {
    const { tree: path, mounts } = await tree();
    rmSync(join(path, 'design', 'mockups', 'run.html'));
    const removed: PlanMockup[] = [{ screen: 'run', change: 'removed' }];
    await expect(checkMockupsFolder(mounts, null, removed)).resolves.toBeUndefined();
    await expect(checkMockupsFolder(mounts, null, [])).rejects.toThrow('design/mockups/run.html');
    write(path, 'design/mockups/run.html', '<h1>Hand edit</h1>');
    await expect(checkMockupsFolder(mounts, null, removed)).rejects.toThrow('design/mockups/run.html');
  });
});
