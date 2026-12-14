import { FakeBrowser, get, TestClient } from './cdp-relay.spec-helpers';
import { RelayListener } from './listener';

describe('RelayListener', () => {
  const browsers: FakeBrowser[] = [];
  const listeners: RelayListener[] = [];
  const clients: TestClient[] = [];
  let warnings: string[] = [];
  let warned: () => void = () => undefined;

  async function startBrowser(): Promise<FakeBrowser> {
    const browser = new FakeBrowser();
    await browser.start();
    browsers.push(browser);
    return browser;
  }

  async function listenTo(browser: FakeBrowser): Promise<{ listener: RelayListener; port: number }> {
    const listener = new RelayListener(
      { browserUrl: browser.url, contextId: 'CTX-A', allowFrom: '127.0.0.1' },
      (text) => {
        warnings.push(text);
        warned();
      },
    );
    listeners.push(listener);
    return { listener, port: await listener.listen() };
  }

  async function connect(port: number): Promise<TestClient> {
    const client = await TestClient.connect(port);
    if (typeof client === 'number') throw new Error(`The listener refused the client with ${client}`);
    clients.push(client);
    return client;
  }

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await Promise.all(listeners.splice(0).map((listener) => listener.close()));
    await Promise.all(browsers.splice(0).map((browser) => browser.stop()));
    warnings = [];
    warned = () => undefined;
  });

  it('stops the version request of a connection whose upstream is still being opened before close() returns', async () => {
    const browser = await startBrowser();
    browser.holdVersion();
    const { listener, port } = await listenTo(browser);
    await connect(port);
    await browser.versionRequested();
    await listener.close();
    await browser.versionRequestsEnded();
    expect(warnings).toEqual([]);
  });

  it("stops the version request of a client's /json/version before close() returns", async () => {
    const browser = await startBrowser();
    browser.holdVersion();
    const { listener, port } = await listenTo(browser);
    const pending = get(port, '/json/version').then(
      () => undefined,
      () => undefined,
    );
    await browser.versionRequested();
    await listener.close();
    await browser.versionRequestsEnded();
    expect(warnings).toEqual([]);
    await pending;
  });

  it('stops the version request of a connection whose client left before close() returns', async () => {
    const browser = await startBrowser();
    browser.holdVersion();
    const { listener, port } = await listenTo(browser);
    const client = await connect(port);
    await browser.versionRequested();
    await client.close();
    await listener.close();
    await browser.versionRequestsEnded();
    expect(warnings).toEqual([]);
  });

  it("warns when the renderer's browser cannot be reached", async () => {
    const browser = await startBrowser();
    await browser.stop();
    const { port } = await listenTo(browser);
    const warning = new Promise<void>((resolve) => (warned = resolve));
    await connect(port);
    await warning;
    expect(warnings[0]).toMatch(/^The renderer's browser could not be reached/);
  });
});
