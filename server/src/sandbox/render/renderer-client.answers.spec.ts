import { existsSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AnswerResponse, StatedAnswers } from '../../contract/settled/answers';
import type { Egress } from '../containers/egress';
import { RendererClient, type RenderBrowser, type RenderRequest } from './renderer-client';

/** A PNG of the viewport's size: the signature and an IHDR chunk are all a header check reads. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

/** An answer the app page gets while it opens: its path, its status and its body. */
interface Answer {
  path: string;
  status: number;
  body: string;
}

/** A browser whose one page gets the answers while it opens, and whose waits all settle. */
function fakeBrowser(answers: Answer[]): RenderBrowser {
  let viewport = { width: 0, height: 0 };
  let onResponse: (response: AnswerResponse) => void = () => undefined;
  const page = {
    setViewportSize: (size: { width: number; height: number }) => {
      viewport = size;
      return Promise.resolve();
    },
    on: (_event: 'response', handler: (response: AnswerResponse) => void) => {
      onResponse = handler;
    },
    url: () => 'http://localhost:3921/',
    goto: (url: string) => {
      for (const answer of answers) {
        onResponse({
          url: () => new URL(answer.path, url).href,
          status: () => answer.status,
          headers: () => ({}),
          body: () => Promise.resolve(Buffer.from(answer.body)),
          request: () => ({ resourceType: () => 'fetch', method: () => 'GET' }),
        });
      }
      return Promise.resolve(null);
    },
    setContent: () => Promise.resolve(),
    evaluate: <R>() => Promise.resolve([]) as unknown as Promise<R>,
    waitForFunction: () => Promise.resolve(),
    screenshot: () => Promise.resolve(png(viewport.width, viewport.height)),
    fill: () => Promise.resolve(),
    click: () => Promise.resolve(),
    waitForLoadState: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return {
    isConnected: () => true,
    newContext: () =>
      Promise.resolve({
        clock: { install: () => Promise.resolve() },
        addInitScript: () => Promise.resolve(),
        newCDPSession: () =>
          Promise.resolve({
            send: () => Promise.resolve({ targetInfo: { browserContextId: 'context-1' } }),
            detach: () => Promise.resolve(),
          }),
        route: () => Promise.resolve(),
        newPage: () => Promise.resolve(page),
        close: () => Promise.resolve(),
      }),
    close: () => Promise.resolve(),
  };
}

function setup(answers: Answer[] = []) {
  const egress = {
    leasePort: () => Promise.resolve({ proxy: 'http://198.19.0.2:3200', release: () => '' }),
  } as unknown as Egress;
  const client = new RendererClient({
    cdpUrl: 'http://198.19.0.3:9222',
    egress: () => egress,
    openRelay: () => Promise.resolve({ target: '198.19.0.4:40001', close: () => Promise.resolve() }),
    connect: () => Promise.resolve(fakeBrowser(answers)),
  });
  return { client, dir: mkdtempSync(join(tmpdir(), 'swarmloop-render-')) };
}

const app = (dir: string, answers?: StatedAnswers): RenderRequest => ({
  run: 'run-1',
  source: { url: 'http://localhost:3921/' },
  sizes: [
    { width: 1440, height: 900, output: join(dir, 'out', 'desktop.png') },
    { width: 390, height: 844, output: join(dir, 'out', 'phone.png') },
  ],
  scheme: 'light',
  hosts: ['localhost:3921'],
  fonts: [],
  answers,
});

const counted = (answers: StatedAnswers['counted']): StatedAnswers => ({ counted: answers, uncounted: [] });

describe('RendererClient with stated answers', () => {
  it('pictures a page whose stated 403 comes, at each size', async () => {
    const { client, dir } = setup([{ path: '/api/x', status: 403, body: 'Forbidden' }]);
    const result = await client.render(app(dir, counted([{ method: 'GET', path: '/api/x', status: 403 }])));
    expect(result.ok).toBe(true);
    expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(true);
    expect(existsSync(join(dir, 'out', 'phone.png'))).toBe(true);
  });

  it('pictures a page whose stated empty list comes, at each size', async () => {
    const { client, dir } = setup([{ path: '/api/runs', status: 200, body: '[]' }]);
    const result = await client.render(app(dir, counted([{ method: 'GET', path: '/api/runs', status: 'empty' }])));
    expect(result.ok).toBe(true);
    expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(true);
    expect(existsSync(join(dir, 'out', 'phone.png'))).toBe(true);
  });

  it('fails with no picture when the stated 403 is answered another way', async () => {
    const { client, dir } = setup([{ path: '/api/x', status: 404, body: '' }]);
    const result = await client.render(app(dir, counted([{ method: 'GET', path: '/api/x', status: 403 }])));
    expect(result.ok).toBe(false);
    expect(result.log).toContain("the page's request GET /api/x answered 404");
    expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
  });

  it('fails with no picture when the stated empty list has data', async () => {
    const { client, dir } = setup([{ path: '/api/runs', status: 200, body: '[{"id":1}]' }]);
    const result = await client.render(app(dir, counted([{ method: 'GET', path: '/api/runs', status: 'empty' }])));
    expect(result.ok).toBe(false);
    expect(result.log).toContain("the page's request GET /api/runs never answered empty, the answer stated for it");
    expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
  });

  it('fails with no picture when a stated request never comes', async () => {
    const { client, dir } = setup();
    const result = await client.render(app(dir, counted([{ method: 'GET', path: '/api/x', status: 403 }])));
    expect(result.ok).toBe(false);
    expect(result.log).toContain("the page's request GET /api/x never answered 403, the answer stated for it");
    expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
  });

  it('judges an uncounted answer as not stated, and says so', async () => {
    const { client, dir } = setup([{ path: '/api/x', status: 403, body: '' }]);
    const uncounted: StatedAnswers = { counted: [], uncounted: [{ method: 'GET', path: '/api/x', status: 403 }] };
    const result = await client.render(app(dir, uncounted));
    expect(result.ok).toBe(false);
    expect(result.log).toContain('it was not counted');
  });

  it('judges a request with no stated answers as before', async () => {
    const { client, dir } = setup([{ path: '/api/x', status: 403, body: '' }]);
    const result = await client.render(app(dir));
    expect(result.ok).toBe(false);
    expect(result.log).toContain("the page's request GET /api/x answered 403");
  });
});
