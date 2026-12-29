import { untilSignal } from '../../core/errors/halted-runs';
import { settleAfterHalt } from '../../testing/halt-clock.spec-helpers';
import type { Egress } from '../containers/egress';
import { RendererClient, type RenderBrowser, type RenderRequest } from './renderer-client';

/** The wait a halt has to end: the step it stops in, and the call that signals that the step has reached it. */
type Stop = 'none' | 'lease' | 'connect' | 'goto' | 'sign-in';

/** A promise that never settles. */
function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/** A promise that settles once the wait has begun, and the call that settles it. */
function reached(): { seen: Promise<void>; reach: () => void } {
  let reach: () => void = () => undefined;
  const seen = new Promise<void>((resolve) => (reach = resolve));
  return { seen, reach };
}

/** Halts once the wait has begun, steps ten seconds, and returns how `pending` ended. */
async function haltAt(seen: Promise<void>, halt: AbortController, reason: unknown, pending: Promise<unknown>) {
  await seen;
  return settleAfterHalt(halt, reason, pending);
}

/** A browser that hangs at `stop`, and records what closed it. */
function fakeBrowser(stop: Stop, reach: () => void) {
  const closes: string[] = [];
  let markClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => (markClosed = resolve));
  const page = {
    on: () => undefined,
    setViewportSize: () => Promise.resolve(),
    goto: () => {
      if (stop === 'goto') {
        reach();
        return never<null>();
      }
      return Promise.resolve(null);
    },
    fill: () => {
      if (stop === 'sign-in') {
        reach();
        return never<void>();
      }
      return Promise.resolve();
    },
    click: () => Promise.resolve(),
    waitForLoadState: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const context = {
    clock: { install: () => Promise.resolve() },
    addInitScript: () => Promise.resolve(),
    newPage: () => Promise.resolve(page),
    close: () => {
      closes.push('context');
      return Promise.resolve();
    },
  };
  const browser = {
    isConnected: () => true,
    newContext: () => Promise.resolve(context),
    close: () => {
      closes.push('browser');
      markClosed();
      return Promise.resolve();
    },
  } as unknown as RenderBrowser;
  return { browser, closes, closed };
}

function setup(stop: Stop, reach: () => void, connectResult?: Promise<RenderBrowser>) {
  const fake = fakeBrowser(stop, reach);
  const leases = { released: 0 };
  let connects = 0;
  const egress = {
    leasePort: (_policy: unknown, signal?: AbortSignal) => {
      if (stop === 'lease') {
        reach();
        return untilSignal(never<unknown>(), signal);
      }
      return Promise.resolve({
        proxy: 'http://198.19.0.2:3200',
        release: () => {
          leases.released += 1;
          return '';
        },
      });
    },
  } as unknown as Egress;
  const client = new RendererClient({
    cdpUrl: 'http://198.19.0.3:9222',
    egress: () => egress,
    openRelay: () => Promise.resolve({ target: '198.19.0.4:40001', close: () => Promise.resolve() }),
    connect: () => {
      connects += 1;
      if (stop === 'connect') {
        reach();
        return connectResult ?? never<RenderBrowser>();
      }
      return Promise.resolve(fake.browser);
    },
  });
  return { client, fake, leases, connects: () => connects };
}

const request = (): RenderRequest => ({
  run: 'run-1',
  source: { url: 'http://localhost:3921/' },
  sizes: [{ width: 1440, height: 900, output: 'never-written.png' }],
  scheme: 'light',
  hosts: ['localhost:3921'],
  fonts: [],
});

const check = {
  run: 'run-1',
  hosts: ['10.9.0.7:3921'],
  fonts: [],
  signIn: { url: 'http://10.9.0.7:3921/login', fields: { '#user': 'test' }, submit: '#go' },
};

describe('RendererClient halts', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a halt during the port lease ends the wait with its reason and connects nothing', async () => {
    const { seen, reach } = reached();
    const { client, connects } = setup('lease', reach);
    const halt = new AbortController();
    const reason = new Error('halted');
    const { value } = await haltAt(seen, halt, reason, client.render(request(), halt.signal));
    expect(value).toBe(reason);
    expect(connects()).toBe(0);
  });

  it('a halt during a connect that never resolves ends the wait, releases the lease and is not an outage', async () => {
    const { seen, reach } = reached();
    const { client, leases } = setup('connect', reach);
    const halt = new AbortController();
    const reason = new Error('halted');
    const { value } = await haltAt(seen, halt, reason, client.render(request(), halt.signal));
    expect(value).toBe(reason);
    expect(leases.released).toBe(1);
    expect(await client.stillDown()).toBeNull();
  });

  it('a browser that arrives after the halt is closed', async () => {
    let arrive: (browser: RenderBrowser) => void = () => undefined;
    const late = new Promise<RenderBrowser>((resolve) => (arrive = resolve));
    const { seen, reach } = reached();
    const { client, fake } = setup('connect', reach, late);
    const halt = new AbortController();
    const reason = new Error('halted');
    const { value } = await haltAt(seen, halt, reason, client.render(request(), halt.signal));
    arrive(fake.browser);
    await fake.closed;
    expect(value).toBe(reason);
    expect(fake.closes).toEqual(['browser']);
  });

  it('a halt during a page load that never ends closes the browser, releases the lease and is not an outage', async () => {
    const { seen, reach } = reached();
    const { client, fake, leases } = setup('goto', reach);
    const halt = new AbortController();
    const reason = new Error('halted');
    const { value } = await haltAt(seen, halt, reason, client.render(request(), halt.signal));
    expect(value).toBe(reason);
    expect(fake.closes).toEqual(['browser']);
    expect(leases.released).toBe(1);
    expect(await client.stillDown()).toBeNull();
  });

  it('a halt during the sign-in of a check browser closes the browser and releases the lease', async () => {
    const { seen, reach } = reached();
    const { client, fake, leases } = setup('sign-in', reach);
    const halt = new AbortController();
    const reason = new Error('halted');
    const call = client.openCheckBrowser(check, () => Promise.resolve(), halt.signal);
    const { value } = await haltAt(seen, halt, reason, call);
    expect(value).toBe(reason);
    expect(fake.closes).toEqual(['browser']);
    expect(leases.released).toBe(1);
    expect(await client.stillDown()).toBeNull();
  });
});
