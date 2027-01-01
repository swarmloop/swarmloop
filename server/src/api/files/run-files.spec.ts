import { NotFoundException } from '@nestjs/common';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeClock } from '../../core/fake-clock.spec-helpers';
import { AttachmentStore } from '../../history/files/attachment-store';
import { keepCheckFiles } from '../../history/files/run-check-files';
import { imagesDir } from '../../history/files/run-paths';
import type { RunRepository } from '../../history/runs/run.repository';
import { RunFiles, withFilePaths } from './run-files';

/** The 24 bytes of a PNG header that say its size. */
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

async function setup() {
  const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: mkdtempSync(join(tmpdir(), 'run-files-')) }));
  const store = new AttachmentStore(config, new FakeClock());
  const runs = { listedRuns: ({ key }: { key: string }) => Promise.resolve(key === 'proj-1' ? [{ key }] : []) };
  const files = new RunFiles(config, runs as unknown as RunRepository, store);
  const attach = async (name: string, bytes: Buffer) => {
    const staged = await store.stage(name, bytes);
    await store.claim('proj-1', [staged.id]);
  };
  return { config, files, attach };
}

describe('RunFiles', () => {
  it('lists the images of the run with their kinds, steps and rounds', async () => {
    const { config, files } = await setup();
    const folder = join(imagesDir(config, 'proj-1'), 'plan', '1');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'drawing-home-1440x900-light.png'), 'x');
    const view = await files.view('proj-1');
    expect(view.images).toEqual([
      {
        step: 'plan',
        round: '1',
        kind: 'drawing',
        screen: 'home',
        width: 1440,
        height: 900,
        scheme: 'light',
        path: '/files/proj-1/images/plan/1/drawing-home-1440x900-light.png',
      },
    ]);
  });

  it('lists no check files before a check keeps any', async () => {
    const { files } = await setup();
    expect((await files.view('proj-1')).checkFiles).toEqual([]);
  });

  it('lists the files a check kept', async () => {
    const { config, files } = await setup();
    const folder = join(config.env.SWARMLOOP_ROOT as string, 'artifacts');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'home.webm'), 'x');
    writeFileSync(join(folder, 'index.html'), '<h1>report</h1>');
    await keepCheckFiles(config, 'proj-1', { attempt: 1, repo: 'web', index: 0, command: 'e2e' }, folder);
    const view = await files.view('proj-1');
    expect(view.checkFiles).toEqual([
      {
        attempt: 1,
        repo: 'web',
        index: 0,
        command: 'e2e',
        kind: 'video',
        name: 'home.webm',
        path: '/files/proj-1/images/check-files/1/web/0/home.webm',
      },
      {
        attempt: 1,
        repo: 'web',
        index: 0,
        command: 'e2e',
        kind: 'page',
        name: 'index.html',
        path: '/files/proj-1/images/check-files/1/web/0/index.html',
      },
    ]);
    expect(view.reports).toEqual([
      {
        attempt: 1,
        repo: 'web',
        index: 0,
        command: 'e2e',
        path: '/files/proj-1/images/check-files/1/web/0/index.html',
        archive: '/runs/proj-1/check-files/1/web/0/archive',
      },
    ]);
  });

  it('lists every attachment with its path, and image attachments as references of the start', async () => {
    const { files, attach } = await setup();
    await attach('shot.png', png(800, 600));
    await attach('notes.txt', Buffer.from('abc'));
    const view = await files.view('proj-1');
    expect(view.attachments).toEqual([
      { id: 'notes.txt', name: 'notes.txt', size: 3, path: '/files/proj-1/attachments/notes.txt' },
      { id: 'shot.png', name: 'shot.png', size: 24, path: '/files/proj-1/attachments/shot.png' },
    ]);
    expect(view.images).toEqual([
      {
        step: 'start',
        round: '0',
        kind: 'reference',
        screen: 'shot.png',
        width: 800,
        height: 600,
        scheme: 'light',
        path: '/files/proj-1/attachments/shot.png',
      },
    ]);
  });

  it('gives an image attachment that is not a PNG the size 0 by 0', async () => {
    const { files, attach } = await setup();
    await attach('photo.jpg', Buffer.from('jpeg bytes that are long enough to read a header from'));
    expect((await files.view('proj-1')).images).toEqual([
      expect.objectContaining({ screen: 'photo.jpg', width: 0, height: 0 }),
    ]);
  });

  it('answers 404 for a run it does not know', async () => {
    const { files } = await setup();
    await expect(files.view('proj-9')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('withFilePaths', () => {
  it('adds the route of the owner to each file, with the name encoded', () => {
    expect(withFilePaths('proj-1', [{ id: 'a', name: 'a b.png', size: 1 }])).toEqual([
      { id: 'a', name: 'a b.png', size: 1, path: '/files/proj-1/attachments/a%20b.png' },
    ]);
  });

  it('keeps the route of a file that has one, and gives a file without one the attachments route', () => {
    const picture = '/files/proj-1/images/plan/1/drawing-home-1440x900-light.png';
    expect(
      withFilePaths('proj-1', [
        { id: 'a', name: 'drawing-home-1440x900-light.png', size: 1, path: picture },
        { id: 'b', name: 'notes.txt', size: 2 },
      ]),
    ).toEqual([
      { id: 'a', name: 'drawing-home-1440x900-light.png', size: 1, path: picture },
      { id: 'b', name: 'notes.txt', size: 2, path: '/files/proj-1/attachments/notes.txt' },
    ]);
  });
});
