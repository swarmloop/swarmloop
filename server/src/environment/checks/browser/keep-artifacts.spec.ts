import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { DEFAULT_CHECK_ARTIFACTS } from '../../image/manifest-types';
import { keepArtifacts, keptFolderOf } from './keep-artifacts';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'check-artifacts-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const mount = { hostPath: join(root, 'web'), containerPath: '/work' };
  const put = (folder: string, name: string): void => {
    mkdirSync(join(mount.hostPath, folder), { recursive: true });
    writeFileSync(join(mount.hostPath, folder, name), 'x');
  };
  return { config, mount, put };
}

const at = { attempt: 2, repo: 'web', index: 3, command: 'npx e2e run' };

describe('keepArtifacts', () => {
  it('keeps the files of the default folder and names each one for implement', async () => {
    const { config, mount, put } = setup();
    put('test-results', 'home.png');
    put('test-results', 'trace.zip');
    put('test-results', 'notes.exe');
    const { kept, block } = await keepArtifacts(config, 'run-1', mount, DEFAULT_CHECK_ARTIFACTS, at);
    expect(kept.map((file) => file.name)).toEqual(['home.png', 'trace.zip']);
    expect(block.split('\n')).toEqual([
      "Files of this check (2 kept, 1 other files not kept), in the run's images folder, mounted for implement at /work/brief/images:",
      '/work/brief/images/check-files/2/web/3/home.png',
      '/work/brief/images/check-files/2/web/3/trace.zip',
    ]);
  });

  it('reads the folder the check names, and encodes the repository in the paths', async () => {
    const { config, mount, put } = setup();
    put('out/shots', 'a.png');
    const { block } = await keepArtifacts(config, 'run-1', mount, 'out/shots', { ...at, repo: 'org/web' });
    expect(block).toContain('/work/brief/images/check-files/2/org%2Fweb/3/a.png');
  });

  it('has no block when the check kept nothing', async () => {
    const { config, mount, put } = setup();
    put('test-results', 'notes.exe');
    expect(await keepArtifacts(config, 'run-1', mount, DEFAULT_CHECK_ARTIFACTS, at)).toEqual({ kept: [], block: '' });
  });

  it('keeps nothing from a folder that is a link out of the worktree', async () => {
    const { config, mount } = setup();
    const outside = join(mount.hostPath, '..', 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.png'), 'x');
    mkdirSync(mount.hostPath, { recursive: true });
    symlinkSync(outside, join(mount.hostPath, 'test-results'));
    expect(await keepArtifacts(config, 'run-1', mount, DEFAULT_CHECK_ARTIFACTS, at)).toEqual({ kept: [], block: '' });
  });
});

describe('keptFolderOf', () => {
  it('gives the folder a check names, the default for a browser check, and none otherwise', () => {
    expect(keptFolderOf({ run: 'npx report', artifacts: 'out/report' })).toBe('out/report');
    expect(keptFolderOf({ run: 'npx e2e', browser: true, artifacts: 'shots' })).toBe('shots');
    expect(keptFolderOf({ run: 'npx e2e', browser: true })).toBe(DEFAULT_CHECK_ARTIFACTS);
    expect(keptFolderOf({ run: 'npm test' })).toBeUndefined();
    expect(keptFolderOf('npm test')).toBeUndefined();
    expect(keptFolderOf(undefined)).toBeUndefined();
  });
});
