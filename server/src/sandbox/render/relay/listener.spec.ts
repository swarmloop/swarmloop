import { BrowserPages } from './browser-pages.spec-helpers';
import { FakeBrowser, get, TestClient } from './cdp-relay.spec-helpers';
import { RelayListener } from './listener';

type Json = Record<string, unknown>;

const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

/** The target and the session a client was attached to by an event whose target matches. */
async function attachment(
  client: TestClient,
  matches: (info: { targetId: string; openerId?: string }) => boolean,
): Promise<{ targetId: string; sessionId: string }> {
  const event = await client.event('Target.attachedToTarget', (message) =>
    matches((message.params as { targetInfo: { targetId: string; openerId?: string } }).targetInfo),
  );
  const params = event.params as { sessionId: string; targetInfo: { targetId: string } };
  return { targetId: params.targetInfo.targetId, sessionId: params.sessionId };
}

/** What a client was sent that is not an answer: each event's method and the target its attach names. */
function eventsOf(client: TestClient): unknown[] {
  return client.messages
    .filter((message) => message.method)
    .map((message) => [message.method, (message.params as { targetInfo?: { targetId: string } }).targetInfo?.targetId]);
}

describe('RelayListener', () => {
  const browsers: FakeBrowser[] = [];
  const listeners: RelayListener[] = [];
  const clients: TestClient[] = [];
  let warnings: string[] = [];
  let warned: () => void = () => undefined;

  async function startBrowser(respond?: ConstructorParameters<typeof FakeBrowser>[0]): Promise<FakeBrowser> {
    const browser = new FakeBrowser(respond);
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

  /** A client that asked the browser to attach it to every new page; the browser numbers connections by the order they answer. */
  async function connectAttached(port: number): Promise<TestClient> {
    const client = await connect(port);
    client.send({ id: 1, method: 'Target.setAutoAttach', params: AUTO_ATTACH });
    await client.reply(1);
    return client;
  }

  /** Resolves when the browser was told by this connection to resume and detach the session of a page that is not its own. */
  async function releasedBy(browser: FakeBrowser, connection: number, targetId: string): Promise<void> {
    const sessionId = `S-${targetId}-${connection}`;
    await browser.receivedMatching((m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === sessionId);
    await browser.receivedMatching(
      (m) => m.method === 'Target.detachFromTarget' && (m.params as Json).sessionId === sessionId,
    );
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

  it('keeps a popup whose opener closed with its connection while other connections work, and its navigation is sent', async () => {
    const pages = new BrowserPages();
    pages.holdCreateReply('B', (message) => message.method === 'Target.closeTarget');
    const browser = await startBrowser(pages.respond);
    const { port } = await listenTo(browser);
    const [a, b, c] = [await connectAttached(port), await connectAttached(port), await connectAttached(port)];

    a.send({ id: 2, method: 'Target.createTarget', params: { url: 'A' } });
    const openerId = String(((await a.reply(2)).result as Json).targetId);
    const opener = await attachment(a, (info) => info.targetId === openerId);
    // B's create waits while the popup comes, and C creates and resumes a page.
    b.send({ id: 2, method: 'Target.createTarget', params: { url: 'B' } });
    await browser.receivedMatching((m) => m.method === 'Target.createTarget' && (m.params as Json).url === 'B');
    c.send({ id: 2, method: 'Target.createTarget', params: { url: 'C' } });
    const pageOfC = String(((await c.reply(2)).result as Json).targetId);
    const sessionOfC = (await attachment(c, (info) => info.targetId === pageOfC)).sessionId;
    c.send({ id: 3, method: 'Runtime.runIfWaitingForDebugger', sessionId: sessionOfC });
    await c.reply(3);

    a.send({ id: 3, method: 'Runtime.runIfWaitingForDebugger', sessionId: opener.sessionId });
    await a.reply(3);
    a.send({ id: 4, method: 'Runtime.evaluate', sessionId: opener.sessionId, params: { expression: 'window.open()' } });
    await a.reply(4);
    const popup = await attachment(a, (info) => info.openerId === openerId);
    a.send({ id: 5, method: 'Runtime.runIfWaitingForDebugger', sessionId: popup.sessionId });
    await a.reply(5);
    a.send({ id: 6, method: 'Target.closeTarget', params: { targetId: openerId } });
    await a.reply(6);
    const pageOfB = String(((await b.reply(2)).result as Json).targetId);

    a.send({ id: 7, method: 'Emulation.setDeviceMetricsOverride', sessionId: popup.sessionId, params: {} });
    a.send({ id: 8, method: 'Runtime.evaluate', sessionId: popup.sessionId, params: { expression: 'document.title' } });
    a.send({ id: 9, method: 'Page.navigate', sessionId: popup.sessionId, params: { url: 'http://app/runs' } });
    const [sized, evaluated, navigated] = [await a.reply(7), await a.reply(8), await a.reply(9)];
    for (const answer of [sized, evaluated, navigated]) {
      expect(answer.error).toBeUndefined();
      expect(answer.sessionId).toBe(popup.sessionId);
    }
    const request = await a.event('Network.requestWillBeSent', (message) => message.sessionId === popup.sessionId);
    expect(request.params).toMatchObject({ type: 'Document', request: { url: 'http://app/runs' } });

    for (const client of [a, b, c]) {
      client.send({ id: 10, method: 'Browser.getVersion' });
      await client.reply(10);
    }
    expect(eventsOf(b)).toEqual([['Target.attachedToTarget', pageOfB]]);
    expect(eventsOf(c)).toEqual([['Target.attachedToTarget', pageOfC]]);
    const attachedToA = a.messages.filter((message) => message.method === 'Target.attachedToTarget');
    expect(attachedToA.map((message) => (message.params as { targetInfo: Json }).targetInfo.targetId)).toEqual([
      openerId,
      popup.targetId,
    ]);
    for (const connection of [1, 2]) {
      await releasedBy(browser, connection, openerId);
      await releasedBy(browser, connection, popup.targetId);
    }
    await releasedBy(browser, 0, pageOfC);
    await releasedBy(browser, 1, pageOfC);
    expect(pages.holding(popup.targetId)).toEqual([]);
  });

  it("delivers the popup of a connection's own page to it, and lets another connection resume and detach it", async () => {
    const pages = new BrowserPages();
    const browser = await startBrowser(pages.respond);
    const { port } = await listenTo(browser);
    const [a, b] = [await connectAttached(port), await connectAttached(port)];

    a.send({ id: 2, method: 'Target.createTarget', params: { url: 'A' } });
    const openerId = String(((await a.reply(2)).result as Json).targetId);
    const opener = await attachment(a, (info) => info.targetId === openerId);
    a.send({ id: 3, method: 'Runtime.evaluate', sessionId: opener.sessionId, params: { expression: 'window.open()' } });
    await a.reply(3);

    const popup = await attachment(a, (info) => info.openerId === openerId);
    await releasedBy(browser, 1, popup.targetId);
    b.send({ id: 2, method: 'Browser.getVersion' });
    await b.reply(2);
    expect(eventsOf(b)).toEqual([]);
  });

  it('lets a connection use a target attached on its own session, and no other connection see it or name its session', async () => {
    const pages = new BrowserPages();
    const frame = { targetId: 'FRAME-1', browserContextId: 'CTX-A', type: 'iframe' };
    const browser = await startBrowser((message, connection) => {
      if (message.method === 'Target.setAutoAttach' && message.sessionId) {
        return [
          {
            method: 'Target.attachedToTarget',
            sessionId: message.sessionId,
            params: { sessionId: 'S-FRAME', waitingForDebugger: false, targetInfo: frame },
          },
          { id: message.id, sessionId: message.sessionId, result: {} },
        ];
      }
      if (message.method === 'Runtime.evaluate' && message.sessionId === 'S-FRAME') {
        // Once the owner has the frame, the browser tells every connection of it.
        return [
          { id: message.id, sessionId: 'S-FRAME', result: {} },
          () => ({ method: 'Target.targetCreated', params: { targetInfo: frame } }),
        ];
      }
      return pages.respond(message, connection);
    });
    const { port } = await listenTo(browser);
    const [a, b] = [await connectAttached(port), await connectAttached(port)];

    a.send({ id: 2, method: 'Target.createTarget', params: { url: 'A' } });
    const pageId = String(((await a.reply(2)).result as Json).targetId);
    const page = await attachment(a, (info) => info.targetId === pageId);
    a.send({ id: 3, method: 'Target.setAutoAttach', sessionId: page.sessionId, params: AUTO_ATTACH });
    await a.reply(3);
    await attachment(a, (info) => info.targetId === 'FRAME-1');

    a.send({ id: 4, method: 'Runtime.evaluate', sessionId: 'S-FRAME', params: { expression: '1' } });
    expect((await a.reply(4)).error).toBeUndefined();
    b.send({ id: 3, method: 'Runtime.evaluate', sessionId: 'S-FRAME', params: { expression: '2' } });
    expect(((await b.reply(3)).error as Json).message).toBe('The session is not one of this connection');
    b.send({ id: 4, method: 'Browser.getVersion' });
    await b.reply(4);

    expect(eventsOf(b)).toEqual([]);
    const evaluations = browser.received.filter((m) => m.method === 'Runtime.evaluate' && m.sessionId === 'S-FRAME');
    expect(evaluations.map((m) => (m.params as Json).expression)).toEqual(['1']);
  });
});
