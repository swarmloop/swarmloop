import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import type { Egress } from '../containers/egress';
import type { AnswerResponse } from '../../contract/settled/answers';
import type { FontFace } from '../../contract/settled/font-faces';
import { RendererClient, type RenderBrowser, type RenderRequest } from './renderer-client';
import { RendererUnavailable } from './renderer-unavailable';
import { STEADY_NOW } from './steady-page';

/** A PNG of the viewport's size: the signature and an IHDR chunk are all a header check reads. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function dimensions(file: string): string {
  const bytes = readFileSync(file);
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

interface Route {
  matches: (url: URL) => boolean;
  handle: (route: { request(): { url(): string }; fulfill(options: { path: string }): Promise<void> }) => Promise<void>;
}

interface FakeOptions {
  faces?: FontFace[];
  gotoError?: Error;
  dropped?: boolean;
  /** A selector the page does not have. */
  missingSelector?: string;
  /** The answers the app page gets while it opens. */
  answers?: { path: string; status: number; body: string; type?: string }[];
  /** The page, an app page or a drawing, still shows a loading state when the wait for it runs out. */
  stillLoading?: boolean;
  /** The boxes of an app page's landmarks still move when the wait for them runs out. A drawing is not waited for. */
  layoutMoves?: boolean;
}

function fakeBrowser(options: FakeOptions = {}) {
  const seen = {
    contexts: [] as unknown[],
    opened: [] as string[],
    html: [] as string[],
    /** The waitUntil of each navigation and content set, in order. */
    waits: [] as string[],
    closed: 0,
    routes: [] as Route[],
    /** What the page was asked to do, in order. */
    events: [] as string[],
    clock: [] as { time: string }[],
    scripts: [] as string[],
    /** What the browser's own close calls did, in order. */
    closes: [] as string[],
  };
  let viewport = { width: 0, height: 0 };
  let connected = true;
  let onResponse: (response: AnswerResponse) => void = () => undefined;
  let opened = '';
  const page = {
    setViewportSize: (size: { width: number; height: number }) => {
      viewport = size;
      return Promise.resolve();
    },
    on: (_event: 'response', handler: (response: AnswerResponse) => void) => {
      onResponse = handler;
    },
    url: () => opened,
    goto: (url: string, gotoOptions: { waitUntil: string }) => {
      if (options.gotoError) {
        connected = !options.dropped;
        return Promise.reject(options.gotoError);
      }
      opened = url;
      seen.opened.push(url);
      seen.waits.push(gotoOptions.waitUntil);
      for (const answer of options.answers ?? []) {
        onResponse({
          url: () => new URL(answer.path, url).href,
          status: () => answer.status,
          headers: () => ({}),
          body: () => Promise.resolve(Buffer.from(answer.body)),
          request: () => ({ resourceType: () => answer.type ?? 'fetch', method: () => 'GET' }),
        });
      }
      return Promise.resolve(null);
    },
    setContent: (html: string, contentOptions: { waitUntil: string }) => {
      seen.html.push(html);
      seen.waits.push(contentOptions.waitUntil);
      return Promise.resolve();
    },
    evaluate: <R>() => Promise.resolve(options.faces ?? []) as unknown as Promise<R>,
    waitForFunction: (script: { name: string }) => {
      const timedOut = Object.assign(new Error('Timeout 15000ms exceeded'), { name: 'TimeoutError' });
      if (script.name === 'landmarksStill') {
        return options.layoutMoves ? Promise.reject(timedOut) : Promise.resolve();
      }
      if (script.name !== 'nothingBusy') {
        return Promise.resolve();
      }
      seen.events.push('waited for loading to end');
      return options.stillLoading ? Promise.reject(timedOut) : Promise.resolve();
    },
    screenshot: () => {
      seen.events.push('screenshot');
      return Promise.resolve(png(viewport.width, viewport.height));
    },
    fill: (selector: string, value: string) => {
      if (selector === options.missingSelector) {
        return Promise.reject(new Error(`waiting for locator('${selector}')`));
      }
      seen.events.push(`fill ${selector}=${value}`);
      return Promise.resolve();
    },
    click: (selector: string) => {
      seen.events.push(`click ${selector}`);
      return Promise.resolve();
    },
    waitForLoadState: () => Promise.resolve(),
    close: () => {
      seen.events.push('page closed');
      return Promise.resolve();
    },
  };
  const browser: RenderBrowser = {
    isConnected: () => connected,
    newContext: (contextOptions) => {
      seen.contexts.push(contextOptions);
      const id = `context-${seen.contexts.length}`;
      return Promise.resolve({
        clock: {
          install: (clock: { time: string }) => {
            seen.clock.push(clock);
            return Promise.resolve();
          },
        },
        addInitScript: (script: string) => {
          seen.scripts.push(script);
          return Promise.resolve();
        },
        newCDPSession: () => {
          seen.events.push('session opened');
          return Promise.resolve({
            send: () => {
              seen.events.push('context id read');
              return Promise.resolve({ targetInfo: { browserContextId: id } });
            },
            detach: () => Promise.resolve(),
          });
        },
        route: (matches: Route['matches'], handle: Route['handle']) => {
          seen.routes.push({ matches, handle });
          return Promise.resolve();
        },
        newPage: () => Promise.resolve(page),
        close: () => {
          seen.closes.push(`context ${id}`);
          return Promise.resolve();
        },
      });
    },
    close: () => {
      seen.closed += 1;
      seen.closes.push('browser');
      return Promise.resolve();
    },
  };
  return { browser, seen };
}

function setup(options: FakeOptions = {}, connectError?: Error) {
  const state = { connectError };
  const fake = fakeBrowser(options);
  const lease = { leased: [] as { hosts: string[]; run: string; fonts?: string[] }[], released: 0 };
  const egress = {
    leasePort: (policy: { hosts: string[]; run: string; fonts?: string[] }) => {
      lease.leased.push(policy);
      return Promise.resolve({
        proxy: 'http://198.19.0.2:3200',
        release: () => {
          lease.released += 1;
          return '2026-11-30T10:00:00Z CONNECT localhost:3921 allowed run-1\n';
        },
      });
    },
  } as unknown as Egress;
  const relays = { opened: [] as { contextId: string; allowFrom: string; browserUrl: string }[], closed: 0 };
  const state2 = { relayError: undefined as Error | undefined };
  const client = new RendererClient({
    cdpUrl: 'http://198.19.0.3:9222',
    egress: () => egress,
    openRelay: (request) => {
      if (state2.relayError) {
        return Promise.reject(state2.relayError);
      }
      relays.opened.push(request);
      return Promise.resolve({
        target: `198.19.0.4:${40000 + relays.opened.length}`,
        close: () => {
          relays.closed += 1;
          return Promise.resolve();
        },
      });
    },
    connect: () => (state.connectError ? Promise.reject(state.connectError) : Promise.resolve(fake.browser)),
  });
  const dir = mkdtempSync(join(tmpdir(), 'swarmloop-render-'));
  return { client, fake, lease, state, relays, relayFailure: state2, dir };
}

const sizes = (dir: string) => [
  { width: 1440, height: 900, output: join(dir, 'out', 'desktop.png') },
  { width: 390, height: 844, output: join(dir, 'out', 'phone.png') },
];

describe('RendererClient', () => {
  it('renders an HTML file at each size into a PNG of that size', async () => {
    const { client, fake, dir } = setup();
    const htmlFile = join(dir, 'page.html');
    writeFileSync(htmlFile, '<h1>Overview</h1>');
    const result = await client.render({
      run: 'run-1',
      source: { htmlFile },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: [],
      fonts: [],
    });
    expect(result.ok).toBe(true);
    expect(dimensions(join(dir, 'out', 'desktop.png'))).toBe('1440x900');
    expect(dimensions(join(dir, 'out', 'phone.png'))).toBe('390x844');
    expect(fake.seen.html).toEqual(['<h1>Overview</h1>', '<h1>Overview</h1>']);
  });

  it('opens a URL of the lease in a context whose proxy is the lease port and carries no credentials', async () => {
    const { client, fake, lease, dir } = setup();
    const result = await client.render({
      run: 'run-1',
      source: { url: 'http://localhost:3921/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['localhost:3921'],
      fonts: [],
    });
    expect(result.ok).toBe(true);
    expect(fake.seen.opened).toEqual(['http://localhost:3921/', 'http://localhost:3921/']);
    expect(fake.seen.contexts).toEqual([
      {
        proxy: { server: 'http://198.19.0.2:3200' },
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        colorScheme: 'light',
      },
    ]);
    expect(lease.leased).toEqual([{ hosts: ['localhost:3921'], run: 'run-1', fonts: [] }]);
  });

  it('opens its context with the colour scheme of the request next to the steady settings', async () => {
    const { client, fake, dir } = setup();
    await client.render({
      run: 'run-1',
      source: { url: 'http://localhost:3921/' },
      sizes: sizes(dir),
      scheme: 'dark',
      hosts: ['localhost:3921'],
      fonts: [],
    });
    expect(fake.seen.contexts).toEqual([
      {
        proxy: { server: 'http://198.19.0.2:3200' },
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
        colorScheme: 'dark',
      },
    ]);
  });

  describe('what the page loads', () => {
    const app = (dir: string): RenderRequest => ({
      run: 'run-1',
      source: { url: 'http://localhost:3921/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['localhost:3921'],
      fonts: [],
    });

    it('fails with the path of a fetch that answered 404 and writes no picture', async () => {
      const { client, fake, dir } = setup({ answers: [{ path: '/api/x', status: 404, body: 'Not found' }] });
      const result = await client.render(app(dir));
      expect(result.ok).toBe(false);
      expect(result.log).toContain("the page's request GET /api/x answered 404");
      expect(fake.seen.events).not.toContain('screenshot');
      expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
    });

    it('fails on an empty answer and keeps a page whose answers have data', async () => {
      const empty = setup({ answers: [{ path: '/api/runs', status: 200, body: '[]' }] });
      expect((await empty.client.render(app(empty.dir))).log).toContain('/api/runs answered empty');
      const full = setup({ answers: [{ path: '/api/runs', status: 200, body: '[{"id":1}]' }] });
      expect((await full.client.render(app(full.dir))).ok).toBe(true);
      expect(existsSync(join(full.dir, 'out', 'phone.png'))).toBe(true);
    });

    it('fails a page that still shows a loading state and writes no picture', async () => {
      const { client, fake, dir } = setup({ stillLoading: true });
      const result = await client.render(app(dir));
      expect(result.ok).toBe(false);
      expect(result.log).toContain('the page still shows a loading state');
      expect(result.log).toContain('at 1440x900');
      expect(fake.seen.events).not.toContain('screenshot');
      expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
    });

    it('fails a page whose layout still moves, with the size, and writes no picture', async () => {
      const { client, fake, dir } = setup({ layoutMoves: true });
      const result = await client.render(app(dir));
      expect(result.ok).toBe(false);
      expect(result.log).toContain("the page's layout still moves after 15 s at 1440x900");
      expect(fake.seen.events).not.toContain('screenshot');
      expect(existsSync(join(dir, 'out', 'desktop.png'))).toBe(false);
    });

    it('does not wait for the layout of a drawing', async () => {
      const { client, dir } = setup({ layoutMoves: true });
      const htmlFile = join(dir, 'page.html');
      writeFileSync(htmlFile, '<h1>Overview</h1>');
      expect((await client.render({ ...app(dir), source: { htmlFile } })).ok).toBe(true);
    });

    it('puts a failed answer ahead of a loading page, and a loading page ahead of a missing font', async () => {
      const answered = setup({ answers: [{ path: '/api/x', status: 404, body: '' }], stillLoading: true });
      expect((await answered.client.render(app(answered.dir))).log).toContain(
        "the page's request GET /api/x answered 404",
      );
      const loading = setup({ stillLoading: true, faces: [{ family: 'IBM Plex Mono', status: 'error' }] });
      const result = await loading.client.render(app(loading.dir));
      expect(result.log).toContain('the page still shows a loading state');
      expect(result.log).not.toContain('font did not load');
    });

    it('waits for the loading to end before the picture, for an app page and a drawing', async () => {
      const page = setup();
      await page.client.render({ ...app(page.dir), sizes: sizes(page.dir).slice(0, 1) });
      expect(page.fake.seen.events.filter((event) => event !== 'page closed')).toEqual([
        'waited for loading to end',
        'screenshot',
      ]);
      const drawing = setup();
      const htmlFile = join(drawing.dir, 'page.html');
      writeFileSync(htmlFile, '<h1>Overview</h1>');
      await drawing.client.render({ ...app(drawing.dir), sizes: sizes(drawing.dir).slice(0, 1), source: { htmlFile } });
      expect(drawing.fake.seen.events.filter((event) => event !== 'page closed')).toEqual([
        'waited for loading to end',
        'screenshot',
      ]);
    });

    it('fails a drawing that still shows a loading state and writes no picture', async () => {
      const { client, fake, dir } = setup({ stillLoading: true });
      const htmlFile = join(dir, 'page.html');
      writeFileSync(htmlFile, '<h1>Overview</h1>');
      const result = await client.render({ ...app(dir), source: { htmlFile } });
      expect(result.ok).toBe(false);
      expect(result.log).toContain('the page still shows a loading state');
      expect(fake.seen.events).not.toContain('screenshot');
    });

    it('opens an app page when the network is idle and a drawing when it loads', async () => {
      const page = setup();
      await page.client.render(app(page.dir));
      expect(page.fake.seen.waits).toEqual(['networkidle', 'networkidle']);
      const drawing = setup();
      const htmlFile = join(drawing.dir, 'page.html');
      writeFileSync(htmlFile, '<h1>Overview</h1>');
      await drawing.client.render({ ...app(drawing.dir), source: { htmlFile } });
      expect(drawing.fake.seen.waits).toEqual(['load', 'load']);
    });
  });

  describe('signing in', () => {
    const form = { url: 'http://10.9.0.7:3921/login', fields: { '#user': 'test', '#pass': 'fixture' }, submit: '#go' };
    const request = (dir: string, patch: object = {}): RenderRequest => ({
      run: 'run-1',
      source: { url: 'http://10.9.0.7:3921/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['10.9.0.7:3921'],
      fonts: [],
      ...patch,
    });

    it('fills the fields and submits the form before the first screenshot', async () => {
      const { client, fake, dir } = setup();
      const result = await client.render(request(dir, { signIn: form }));
      expect(result.ok).toBe(true);
      expect(fake.seen.events).toEqual([
        'fill #user=test',
        'fill #pass=fixture',
        'click #go',
        'waited for loading to end',
        'screenshot',
        'waited for loading to end',
        'screenshot',
      ]);
      expect(fake.seen.opened[0]).toBe(form.url);
    });

    it('starts the context with the saved session', async () => {
      const { client, fake, dir } = setup();
      const session = { cookies: [{ name: 'sid', value: 'test' }], origins: [] };
      await client.render(request(dir, { session }));
      expect(fake.seen.contexts).toEqual([
        {
          proxy: { server: 'http://198.19.0.2:3200' },
          storageState: session,
          reducedMotion: 'reduce',
          timezoneId: 'UTC',
          colorScheme: 'light',
        },
      ]);
    });

    it('fails with the reason in the log when the form has no such field, and takes no picture', async () => {
      const { client, fake, lease, dir } = setup({ missingSelector: '#pass' });
      const result = await client.render(request(dir, { signIn: form }));
      expect(result.ok).toBe(false);
      expect(result.log).toContain('sign-in failed');
      expect(result.log).toContain('#pass');
      expect(fake.seen.events).not.toContain('screenshot');
      expect(lease.released).toBe(1);
    });

    it('refuses a sign-in page outside the lease before it leases', async () => {
      const { client, lease, dir } = setup();
      const result = await client.render(request(dir, { signIn: { ...form, url: 'http://server:3920/login' } }));
      expect(result.ok).toBe(false);
      expect(result.log).toContain('server:3920');
      expect(lease.leased).toEqual([]);
    });
  });

  it('refuses a URL outside the lease before it leases or connects, and writes nothing', async () => {
    const { client, fake, lease, dir } = setup();
    const result = await client.render({
      run: 'run-1',
      source: { url: 'http://server:3920/runs' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['localhost:3921'],
      fonts: [],
    });
    expect(result.ok).toBe(false);
    expect(result.log).toContain('server:3920');
    expect(lease.leased).toEqual([]);
    expect(fake.seen.contexts).toEqual([]);
  });

  it('puts the lease log into the log of the result and releases the lease', async () => {
    const { client, lease, dir } = setup();
    const result = await client.render({
      run: 'run-1',
      source: { url: 'http://localhost:3921/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['localhost:3921'],
      fonts: [],
    });
    expect(result.log).toContain('CONNECT localhost:3921 allowed run-1');
    expect(lease.released).toBe(1);
  });

  it('throws DOCKER_UNAVAILABLE when the browser cannot be reached, and releases the lease', async () => {
    const { client, lease, dir } = setup({}, new Error('ECONNREFUSED'));
    const call = client.render({
      run: 'run-1',
      source: { url: 'http://a/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['a'],
      fonts: [],
    });
    await expect(call).rejects.toMatchObject({ code: ERROR_CODES.DOCKER_UNAVAILABLE });
    expect(lease.released).toBe(1);
  });

  it('throws DOCKER_UNAVAILABLE when the browser goes away during the call', async () => {
    const { client, dir } = setup({ gotoError: new Error('Target closed'), dropped: true });
    const call = client.render({
      run: 'run-1',
      source: { url: 'http://a/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['a'],
      fonts: [],
    });
    await expect(call).rejects.toBeInstanceOf(SwarmloopError);
    await expect(call).rejects.toMatchObject({ code: ERROR_CODES.DOCKER_UNAVAILABLE });
  });

  it('is down only after it did not answer, and answers for itself once it does', async () => {
    const { client, fake, state, dir } = setup({}, new Error('ECONNREFUSED'));
    expect(await client.stillDown()).toBeNull();
    const call = client.render({
      run: 'run-1',
      source: { url: 'http://a/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['a'],
      fonts: [],
    });
    await expect(call).rejects.toMatchObject({ code: ERROR_CODES.DOCKER_UNAVAILABLE });
    expect(await client.stillDown()).toContain('ECONNREFUSED');
    state.connectError = undefined;
    expect(await client.stillDown()).toBeNull();
    expect(fake.seen.closed).toBe(1);
    expect(await client.stillDown()).toBeNull();
    expect(fake.seen.closed).toBe(1);
  });

  it('fails a page the proxy refused with the reason in the log, not as an outage', async () => {
    const { client, lease, dir } = setup({ gotoError: new Error('net::ERR_TUNNEL_CONNECTION_FAILED') });
    const result = await client.render({
      run: 'run-1',
      source: { url: 'http://a/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['a'],
      fonts: [],
    });
    expect(result.ok).toBe(false);
    expect(result.log).toContain('ERR_TUNNEL_CONNECTION_FAILED');
    expect(lease.released).toBe(1);
  });

  it('fails with the family name of a font face that did not load', async () => {
    const { client, lease, dir } = setup({ faces: [{ family: 'IBM Plex Mono', status: 'error' }] });
    const htmlFile = join(dir, 'page.html');
    writeFileSync(htmlFile, '<p>x</p>');
    const result = await client.render({
      run: 'run-1',
      source: { htmlFile },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: [],
      fonts: [],
    });
    expect(result.ok).toBe(false);
    expect(result.log).toContain('IBM Plex Mono');
    expect(lease.released).toBe(1);
  });

  it('routes no requests for a project with font files and gives its lease the font files', async () => {
    const { client, fake, lease, dir } = setup();
    const htmlFile = join(dir, 'page.html');
    writeFileSync(htmlFile, '<p>x</p>');
    const fonts = ['/work/fonts/IBM Plex Sans.woff2'];
    await client.render({ run: 'run-1', source: { htmlFile }, sizes: sizes(dir), scheme: 'light', hosts: [], fonts });
    await client.openCheckBrowser({ run: 'run-1', hosts: [], fonts }, () => Promise.resolve());
    expect(fake.seen.routes).toEqual([]);
    expect(lease.leased).toEqual([
      { hosts: [], run: 'run-1', fonts },
      { hosts: [], run: 'run-1', fonts },
    ]);
  });

  it('routes no requests when the project names no font files', async () => {
    const { client, fake, dir } = setup();
    const htmlFile = join(dir, 'page.html');
    writeFileSync(htmlFile, '<p>x</p>');
    await client.render({
      run: 'run-1',
      source: { htmlFile },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: [],
      fonts: [],
    });
    expect(fake.seen.routes).toEqual([]);
  });

  it('refuses to render without the egress proxy', async () => {
    const client = new RendererClient({ cdpUrl: 'http://x:9222', egress: () => null });
    await expect(
      client.render({
        run: 'run-1',
        source: { url: 'http://a/' },
        sizes: [],
        scheme: 'light',
        hosts: ['a'],
        fonts: [],
      }),
    ).rejects.toThrow('needs the egress proxy');
  });

  it('opens a capture context with the clock at the steady time and a seeded Math.random', async () => {
    const { client, fake, dir } = setup();
    await client.render({
      run: 'run-1',
      source: { url: 'http://localhost:3921/' },
      sizes: sizes(dir),
      scheme: 'light',
      hosts: ['localhost:3921'],
      fonts: [],
    });
    expect(fake.seen.clock).toEqual([{ time: STEADY_NOW }]);
    expect(fake.seen.scripts).toHaveLength(1);
    expect(fake.seen.scripts[0]).toContain('Math.random');
  });

  describe('opening a browser for a check', () => {
    const check = { run: 'run-1', hosts: ['10.9.0.7:3921'], fonts: [] as string[] };

    it('hands over the relay address, with the context id, and ends everything after use', async () => {
      const { client, fake, lease, relays } = setup();
      const seen = await client.openCheckBrowser(check, (browser) => Promise.resolve(browser.target));
      expect(seen).toBe('198.19.0.4:40001');
      expect(relays.opened).toEqual([
        { browserUrl: 'http://198.19.0.3:9222', contextId: 'context-1', allowFrom: '198.19.0.2' },
      ]);
      expect(lease.leased).toEqual([{ hosts: ['10.9.0.7:3921'], run: 'run-1', fonts: [] }]);
      expect(fake.seen.contexts[0]).toEqual({
        proxy: { server: 'http://198.19.0.2:3200' },
        reducedMotion: 'reduce',
        timezoneId: 'UTC',
      });
      expect(fake.seen.clock).toEqual([{ time: STEADY_NOW }]);
      expect(relays.closed).toBe(1);
      expect(fake.seen.closes).toEqual(['context context-1', 'browser']);
      expect(lease.released).toBe(1);
    });

    it('gives two calls at once two contexts, two leases and two relays', async () => {
      const { client, lease, relays, fake } = setup();
      const inside: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const calls = [1, 2].map(() =>
        client.openCheckBrowser(check, async (browser) => {
          inside.push(browser.target);
          await gate;
        }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(inside).toHaveLength(2);
      release();
      await Promise.all(calls);
      expect(new Set(relays.opened.map((relay) => relay.contextId)).size).toBe(2);
      expect(fake.seen.contexts).toHaveLength(2);
      expect(lease.leased).toHaveLength(2);
      expect(relays.opened).toHaveLength(2);
      expect(lease.released).toBe(2);
      expect(relays.closed).toBe(2);
    });

    it('throws RendererUnavailable when the renderer cannot be reached, releases the lease and reports it down', async () => {
      const { client, lease, relays } = setup({}, new Error('ECONNREFUSED'));
      await expect(client.openCheckBrowser(check, () => Promise.resolve())).rejects.toBeInstanceOf(RendererUnavailable);
      expect(lease.released).toBe(1);
      expect(relays.opened).toEqual([]);
      expect(await client.stillDown()).toContain('ECONNREFUSED');
    });

    it('refuses without the egress proxy before it leases or connects', async () => {
      const client = new RendererClient({ cdpUrl: 'http://x:9222', egress: () => null });
      await expect(client.openCheckBrowser(check, () => Promise.resolve())).rejects.toThrow('needs the egress proxy');
    });

    it('is an outage, not a failure, when the browser goes away while the context is made ready', async () => {
      const { client, lease } = setup({ gotoError: new Error('Target closed'), dropped: true });
      const signIn = { url: 'http://10.9.0.7:3921/login', fields: {}, submit: '#go' };
      const call = client.openCheckBrowser({ ...check, signIn }, () => Promise.resolve());
      await expect(call).rejects.toBeInstanceOf(RendererUnavailable);
      expect(lease.released).toBe(1);
    });

    it('closes the relay, context, browser and lease when use fails, and passes the error on', async () => {
      const { client, fake, lease, relays } = setup();
      await expect(client.openCheckBrowser(check, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      expect(relays.closed).toBe(1);
      expect(fake.seen.closes).toEqual(['context context-1', 'browser']);
      expect(lease.released).toBe(1);
    });

    it('closes the context, browser and lease when the relay cannot open', async () => {
      const { client, fake, lease, relayFailure } = setup();
      relayFailure.relayError = new Error('no port');
      await expect(client.openCheckBrowser(check, () => Promise.resolve())).rejects.toThrow('no port');
      expect(fake.seen.closes).toEqual(['context context-1', 'browser']);
      expect(lease.released).toBe(1);
    });

    it('signs in on a page that is closed before the context id is read, and starts with the session', async () => {
      const { client, fake } = setup();
      const signIn = { url: 'http://10.9.0.7:3921/login', fields: { '#user': 'test' }, submit: '#go' };
      const session = { cookies: [], origins: [] };
      await client.openCheckBrowser({ ...check, signIn, session }, () => Promise.resolve());
      expect(fake.seen.events).toEqual([
        'fill #user=test',
        'click #go',
        'page closed',
        'session opened',
        'context id read',
        'page closed',
      ]);
      expect(fake.seen.contexts[0]).toMatchObject({ storageState: session });
    });
  });
});
