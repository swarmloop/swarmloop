import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { checkFolderFiles, keepCheckFiles, listRunCheckFiles, reportsOf } from './run-check-files';
import { checkFilesDir } from './run-paths';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'run-check-files-'));
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
  const folder = join(root, 'artifacts');
  const put = (name: string, content = 'x'): void => {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), content);
  };
  return { root, config, folder, put };
}

const at = { attempt: 1, repo: 'web', index: 0, command: 'npx e2e run' };

describe('keepCheckFiles', () => {
  it('moves images, videos and traces into the run, counts the rest and removes the folder', async () => {
    const { config, folder, put } = setup();
    put('home.png');
    put('run/video.WEBM');
    put('trace.zip');
    put('tool.exe');
    symlinkSync(join(folder, 'home.png'), join(folder, 'link.png'));
    const result = await keepCheckFiles(config, 'run-1', at, folder);
    expect(result.kept.map((file) => [file.kind, file.name, file.path])).toEqual([
      ['image', 'home.png', '/files/run-1/images/check-files/1/web/0/home.png'],
      ['video', 'run/video.WEBM', '/files/run-1/images/check-files/1/web/0/run/video.WEBM'],
      ['trace', 'trace.zip', '/files/run-1/images/check-files/1/web/0/trace.zip'],
    ]);
    expect(result.skipped).toBe(1);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(checkFilesDir(config, 'run-1'), '1', 'web', '0', 'tool.exe'))).toBe(false);
  });

  it('keeps HTML, JSON and text files beside the images and counts the rest', async () => {
    const { config, folder, put } = setup();
    put('shot.png');
    put('index.html');
    put('old/page.htm');
    put('data.json');
    put('notes.txt');
    put('README.md');
    put('run.log');
    put('rows.csv');
    put('script.js');
    put('style.css');
    const result = await keepCheckFiles(config, 'run-1', at, folder);
    expect(result.kept.map((file) => [file.kind, file.name])).toEqual([
      ['text', 'README.md'],
      ['data', 'data.json'],
      ['page', 'index.html'],
      ['text', 'notes.txt'],
      ['page', 'old/page.htm'],
      ['text', 'rows.csv'],
      ['text', 'run.log'],
      ['image', 'shot.png'],
    ]);
    expect(result.skipped).toBe(2);
  });

  it('keeps nothing for a missing folder', async () => {
    const { config, folder } = setup();
    expect(await keepCheckFiles(config, 'run-1', at, folder)).toEqual({ kept: [], skipped: 0 });
    expect(await listRunCheckFiles(config, 'run-1')).toEqual([]);
  });

  it('replaces the files of a check index kept before', async () => {
    const { config, folder, put } = setup();
    put('old.png');
    await keepCheckFiles(config, 'run-1', at, folder);
    put('new.png');
    await keepCheckFiles(config, 'run-1', at, folder);
    expect((await listRunCheckFiles(config, 'run-1')).map((file) => file.name)).toEqual(['new.png']);
  });
});

describe('listRunCheckFiles', () => {
  it('lists the kept files with kind, command and route, in order, and a repo with a slash stays one folder', async () => {
    const { config, folder, put } = setup();
    put('a.png');
    await keepCheckFiles(config, 'run-1', { ...at, repo: 'org/web', index: 1, command: 'second' }, folder);
    put('b.zip');
    await keepCheckFiles(config, 'run-1', { ...at, attempt: 2, index: 0, command: 'first' }, folder);
    put('c.mp4');
    await keepCheckFiles(config, 'run-1', { ...at, index: 0, command: 'earlier' }, folder);
    expect(await listRunCheckFiles(config, 'run-1')).toEqual([
      {
        attempt: 1,
        repo: 'org/web',
        index: 1,
        command: 'second',
        kind: 'image',
        name: 'a.png',
        path: '/files/run-1/images/check-files/1/org%252Fweb/1/a.png',
      },
      {
        attempt: 1,
        repo: 'web',
        index: 0,
        command: 'earlier',
        kind: 'video',
        name: 'c.mp4',
        path: '/files/run-1/images/check-files/1/web/0/c.mp4',
      },
      {
        attempt: 2,
        repo: 'web',
        index: 0,
        command: 'first',
        kind: 'trace',
        name: 'b.zip',
        path: '/files/run-1/images/check-files/2/web/0/b.zip',
      },
    ]);
  });

  it('lists the files of a check whose command record is unreadable with an empty command', async () => {
    const { config, folder, put } = setup();
    put('a.png');
    await keepCheckFiles(config, 'run-1', at, folder);
    writeFileSync(join(checkFilesDir(config, 'run-1'), '1', 'web', '0.json'), '{broken');
    expect((await listRunCheckFiles(config, 'run-1')).map((file) => [file.name, file.command])).toEqual([
      ['a.png', ''],
    ]);
  });

  it('lists nothing for a run without check files', async () => {
    const { config } = setup();
    expect(await listRunCheckFiles(config, 'run-1')).toEqual([]);
  });
});

describe('reportsOf', () => {
  it('reads a kept folder with index.html at its root as a report, and a folder without one as none', async () => {
    const { config, folder, put } = setup();
    put('index.html');
    put('picture.png');
    await keepCheckFiles(config, 'run-1', { ...at, repo: 'org/web', index: 1, command: 'report' }, folder);
    put('page/index.html');
    put('home.png');
    await keepCheckFiles(config, 'run-1', { ...at, index: 2, command: 'nested' }, folder);
    put('index.html');
    await keepCheckFiles(config, 'run-1', { ...at, attempt: 2, index: 0, command: 'newest' }, folder);
    put('index.html');
    await keepCheckFiles(config, 'run-1', { ...at, attempt: 2, index: 3, command: 'later' }, folder);
    const files = await listRunCheckFiles(config, 'run-1');
    expect(reportsOf('run-1', files)).toEqual([
      {
        attempt: 2,
        repo: 'web',
        index: 3,
        command: 'later',
        path: '/files/run-1/images/check-files/2/web/3/index.html',
        archive: '/runs/run-1/check-files/2/web/3/archive',
      },
      {
        attempt: 2,
        repo: 'web',
        index: 0,
        command: 'newest',
        path: '/files/run-1/images/check-files/2/web/0/index.html',
        archive: '/runs/run-1/check-files/2/web/0/archive',
      },
      {
        attempt: 1,
        repo: 'org/web',
        index: 1,
        command: 'report',
        path: '/files/run-1/images/check-files/1/org%252Fweb/1/index.html',
        archive: '/runs/run-1/check-files/1/org%2Fweb/1/archive',
      },
    ]);
  });
});

describe('checkFolderFiles', () => {
  it('names every file one kept folder holds, and none for a folder that is not there', async () => {
    const { config, folder, put } = setup();
    put('index.html');
    put('img/a.png');
    await keepCheckFiles(config, 'run-1', at, folder);
    const files = await checkFolderFiles(config, 'run-1', at);
    expect(files.map((file) => file.name)).toEqual(['img/a.png', 'index.html']);
    expect(files[0].path).toBe(join(checkFilesDir(config, 'run-1'), '1', 'web', '0', 'img', 'a.png'));
    expect(await checkFolderFiles(config, 'run-1', { ...at, index: 9 })).toEqual([]);
  });
});
