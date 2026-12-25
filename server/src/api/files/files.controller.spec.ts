import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs';
import { request } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { AuthGuard } from '../../auth/guard/auth.guard';
import { AuthService } from '../../auth/sessions/auth.service';
import { SessionService } from '../../auth/sessions/session.service';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { REPORT_POLICY, type RunFilesView } from '../../contract/documents/run-files';
import { Clock, SystemClock } from '../../core/clock';
import { AttachmentStore } from '../../history/files/attachment-store';
import { keepCheckFiles } from '../../history/files/run-check-files';
import { attachmentsDir, imagesDir } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { checkInput } from '../../core/input/check-input';
import { FilesController, fileName } from './files.controller';
import { ReportPasses } from './report-passes';
import { RunFiles } from './run-files';
import { unzip } from './zip-archive.spec-helpers';

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** The id of the report pass a response sets, as the cookie a browser sends back. */
function passOf(answer: Answer): string {
  const set = [answer.headers['set-cookie']].flat().find((cookie) => cookie?.startsWith('swarmloop_report='));
  return (set ?? '').split(';')[0];
}

function get(port: number, path: string, cookie = 'in'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: 'GET', path, headers: { host: 'localhost', cookie } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('the files routes', () => {
  let app: NestExpressApplication;
  let port: number;

  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), 'files-controller-'));
    const config = new AppConfig(testEnv({ SWARMLOOP_ROOT: root }));
    const put = (dir: string, name: string, content: string): void => {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), content);
    };
    put(attachmentsDir(config, 'proj-1'), 'notes.txt', 'plain notes');
    put(attachmentsDir(config, 'proj-1'), 'drawing.svg', '<svg onload="alert(1)"/>');
    put(attachmentsDir(config, 'proj-1'), 'shot.png', 'png bytes');
    put(imagesDir(config, 'proj-1'), 'checks/1/home-1440x900-light.png', 'screenshot bytes');
    put(imagesDir(config, 'proj-1'), 'check-files/1/web/0/run.webm', 'video bytes');
    put(imagesDir(config, 'proj-1'), 'check-files/1/web/0/trace.zip', 'zip bytes');
    const keep = async (index: number, files: Record<string, string>): Promise<void> => {
      const folder = join(root, 'kept', String(index));
      for (const [name, content] of Object.entries(files)) put(folder, name, content);
      await keepCheckFiles(config, 'proj-1', { attempt: 2, repo: 'web', index, command: 'npx report' }, folder);
    };
    await keep(0, {
      'index.html': '<h1>report</h1>',
      'data.json': '{"rows":3}',
      'notes.txt': 'plain notes',
      'img/shot.png': 'picture bytes',
    });
    await keep(1, { 'index.html': '<h1>other</h1>' });
    put(join(root, 'secret'), 'token.txt', 'secret');
    symlinkSync(join(root, 'secret', 'token.txt'), join(attachmentsDir(config, 'proj-1'), 'link.txt'));
    const module = await Test.createTestingModule({
      controllers: [FilesController],
      providers: [
        RunFiles,
        ReportPasses,
        AttachmentStore,
        { provide: AppConfig, useValue: config },
        { provide: Clock, useClass: SystemClock },
        {
          provide: RunRepository,
          useValue: { listedRuns: ({ key }: { key: string }) => Promise.resolve(key === 'proj-1' ? [{ key }] : []) },
        },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: SessionService, useValue: {} },
        {
          provide: AuthService,
          useValue: {
            check: (credentials: { cookie?: string }) =>
              Promise.resolve({
                allowed: credentials.cookie?.startsWith('in') ?? false,
                actor: 'ann',
                via: 'session',
                session: null,
              }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({ logger: false });
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves a run image inline with its content type', async () => {
    const answer = await get(port, '/files/proj-1/images/checks/1/home-1440x900-light.png');
    expect(answer.status).toBe(200);
    expect(answer.headers['content-type']).toBe('image/png');
    expect(answer.headers['content-disposition']).toBe('inline');
    expect(answer.headers['x-content-type-options']).toBe('nosniff');
    expect(answer.body.toString()).toBe('screenshot bytes');
  });

  it('serves a check video inline and a check trace as a download', async () => {
    const video = await get(port, '/files/proj-1/images/check-files/1/web/0/run.webm');
    const trace = await get(port, '/files/proj-1/images/check-files/1/web/0/trace.zip');
    expect([video.status, video.headers['content-type'], video.headers['content-disposition']]).toEqual([
      200,
      'video/webm',
      'inline',
    ]);
    expect([trace.headers['content-type'], trace.headers['content-disposition']]).toEqual([
      'application/octet-stream',
      'attachment',
    ]);
  });

  it('serves an attachment, a download unless it is a raster image', async () => {
    const png = await get(port, '/files/proj-1/attachments/shot.png');
    const text = await get(port, '/files/proj-1/attachments/notes.txt');
    const svg = await get(port, '/files/proj-1/attachments/drawing.svg');
    expect([png.status, png.headers['content-type'], png.headers['content-disposition']]).toEqual([
      200,
      'image/png',
      'inline',
    ]);
    expect([text.headers['content-type'], text.headers['content-disposition']]).toEqual([
      'application/octet-stream',
      'attachment',
    ]);
    expect([svg.headers['content-type'], svg.headers['content-disposition']]).toEqual([
      'application/octet-stream',
      'attachment',
    ]);
    expect(text.body.toString()).toBe('plain notes');
  });

  it("serves a check's HTML, JSON and text inline with the sandbox policy, and every other file with it too", async () => {
    const base = '/files/proj-1/images/check-files/2/web/0';
    const served = await Promise.all(
      ['index.html', 'data.json', 'notes.txt', 'img/shot.png'].map((name) => get(port, `${base}/${name}`)),
    );
    expect(served.map((answer) => [answer.headers['content-type'], answer.headers['content-disposition']])).toEqual([
      ['text/html; charset=utf-8', 'inline'],
      ['application/json; charset=utf-8', 'inline'],
      ['text/plain; charset=utf-8', 'inline'],
      ['image/png', 'inline'],
    ]);
    const trace = await get(port, '/files/proj-1/images/check-files/1/web/0/trace.zip');
    const attachment = await get(port, '/files/proj-1/attachments/notes.txt');
    for (const answer of [...served, trace, attachment]) {
      expect(answer.headers['content-security-policy']).toBe(REPORT_POLICY);
    }
    expect(attachment.headers['content-disposition']).toBe('attachment');
  });

  it('lets the files of a report in by the pass its index.html gave, and no other file', async () => {
    const base = '/files/proj-1/images/check-files/2/web';
    const page = await get(port, `${base}/0/index.html`);
    const set = String([page.headers['set-cookie']].flat()[0]);
    expect(set).toMatch(
      /^swarmloop_report=[\w-]+; Max-Age=43200; Path=\/; Expires=.*; HttpOnly; Secure; SameSite=None$/,
    );
    expect(passOf(await get(port, `${base}/0/data.json`))).toBe('');
    const pass = passOf(page);
    const allowed = await Promise.all(
      ['0/img/shot.png', '0/data.json', '0/index.html'].map((name) => get(port, `${base}/${name}`, pass)),
    );
    expect(allowed.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(allowed[0].body.toString()).toBe('picture bytes');
    const refused = await Promise.all(
      [
        `${base}/1/index.html`,
        '/files/proj-1/images/checks/1/home-1440x900-light.png',
        '/files/proj-1/images/check-files/1/web/0/run.webm',
        '/files/proj-1/attachments/notes.txt',
        '/files/proj-9/images/check-files/2/web/0/index.html',
        '/runs/proj-1/files',
        '/runs/proj-1/check-files/2/web/0/archive',
      ].map((path) => get(port, path, pass)),
    );
    expect(refused.map((answer) => answer.status)).toEqual([401, 401, 401, 401, 401, 401, 401]);
    const escaped = await get(port, `${base}/0/%2e%2e/1/index.html`, pass);
    expect(escaped.status).toBe(404);
    expect((await get(port, `${base}/0/data.json`, 'out')).status).toBe(401);
  });

  it("keeps a check's report and serves it whole: listed as a report, its index.html with the policy and the pass, its picture by the pass alone, its folder as one zip of every kept file", async () => {
    const listed = JSON.parse((await get(port, '/runs/proj-1/files')).body.toString()) as RunFilesView;
    expect(
      listed.reports.map((report) => [report.attempt, report.index, report.command, report.path, report.archive]),
    ).toEqual([
      [
        2,
        1,
        'npx report',
        '/files/proj-1/images/check-files/2/web/1/index.html',
        '/runs/proj-1/check-files/2/web/1/archive',
      ],
      [
        2,
        0,
        'npx report',
        '/files/proj-1/images/check-files/2/web/0/index.html',
        '/runs/proj-1/check-files/2/web/0/archive',
      ],
    ]);
    const report = listed.reports[1];
    const page = await get(port, report.path);
    expect([page.status, page.headers['content-security-policy'], page.body.toString()]).toEqual([
      200,
      REPORT_POLICY,
      '<h1>report</h1>',
    ]);
    const picture = listed.checkFiles.find((file) => file.name === 'img/shot.png' && file.index === 0)!;
    expect((await get(port, picture.path, passOf(page))).body.toString()).toBe('picture bytes');
    expect((await get(port, picture.path, 'out')).status).toBe(401);
    const archive = await get(port, report.archive);
    expect([archive.status, archive.headers['content-type'], archive.headers['content-disposition']]).toEqual([
      200,
      'application/zip',
      'attachment; filename="proj-1-check-0-files.zip"',
    ]);
    expect(unzip(archive.body).map((file) => [file.name, file.data.toString(), file.crcMatches])).toEqual([
      ['data.json', '{"rows":3}', true],
      ['img/shot.png', 'picture bytes', true],
      ['index.html', '<h1>report</h1>', true],
      ['notes.txt', 'plain notes', true],
    ]);
  });

  it.each([
    ['no login', '/runs/proj-1/check-files/2/web/0/archive', 'out', 401],
    ['a check that kept nothing', '/runs/proj-1/check-files/2/web/7/archive', 'in', 404],
    ['a run that is not there', '/runs/proj-9/check-files/2/web/0/archive', 'in', 404],
    ['a repository named by dots', '/runs/proj-1/check-files/2/%2e%2e/0/archive', 'in', 400],
  ])('answers the archive of %s with %s', async (_what, path, cookie, status) => {
    expect((await get(port, path, cookie)).status).toBe(status);
  });

  it('answers 401 without a session or token, for a file and for the list', async () => {
    const file = await get(port, '/files/proj-1/attachments/notes.txt', 'out');
    const list = await get(port, '/runs/proj-1/files', 'out');
    expect([file.status, list.status]).toEqual([401, 401]);
  });

  it.each([
    ['a path above the folder', '/files/proj-1/attachments/..%2f..%2fsecret%2ftoken.txt'],
    ['a path above the folder, dots encoded', '/files/proj-1/attachments/%2e%2e/%2e%2e/secret/token.txt'],
    ['the other folder of the owner', '/files/proj-1/images/..%2fattachments%2fnotes.txt'],
    ['an owner that is a path', '/files/..%2fproj-1/attachments/notes.txt'],
    ['an owner above the states folder', '/files/../attachments/notes.txt'],
    ['a folder that is neither', '/files/proj-1/secrets/notes.txt'],
    ['a file that is missing', '/files/proj-1/attachments/gone.txt'],
    ['a folder instead of a file', '/files/proj-1/images/checks'],
    ['a link that leads out of the folder', '/files/proj-1/attachments/link.txt'],
    ['a name with a null byte', '/files/proj-1/attachments/notes.txt%00.png'],
  ])('answers 404 for %s', async (_what, path) => {
    expect((await get(port, path)).status).toBe(404);
  });

  it('lists the images and attachments of a run, and answers 404 for an unknown run', async () => {
    const list = await get(port, '/runs/proj-1/files');
    const body = JSON.parse(list.body.toString()) as {
      images: { kind: string; path: string }[];
      attachments: unknown[];
    };
    expect(list.status).toBe(200);
    expect(body.images.map((image) => [image.kind, image.path])).toEqual([
      ['screenshot', '/files/proj-1/images/checks/1/home-1440x900-light.png'],
      ['reference', '/files/proj-1/attachments/shot.png'],
    ]);
    expect(body.attachments).toHaveLength(4);
    expect((await get(port, '/runs/proj-9/files')).status).toBe(404);
  });
});

describe('the file name of a files route', () => {
  it('is a name or the segments of a nested path', () => {
    expect(checkInput(fileName, 'a.png')).toBe('a.png');
    expect(checkInput(fileName, ['dir', 'a.png'])).toEqual(['dir', 'a.png']);
  });

  it.each([
    [4, '"value" must be one of'],
    [[1], '"[0]" must be a string'],
  ])('refuses %j', (name, message) => {
    expect(() => checkInput(fileName, name)).toThrow(message);
  });
});
