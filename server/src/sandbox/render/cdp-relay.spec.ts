import { CdpRelay, RENDER_SERVER_ADDRESS } from './cdp-relay';
import { FakeBrowser, get, TestClient } from './cdp-relay.spec-helpers';

function portOf(target: string): number {
  return Number(target.slice(target.lastIndexOf(':') + 1));
}

function targetInfo(targetId: string, browserContextId: string): Record<string, unknown> {
  return { targetInfo: { targetId, browserContextId, type: 'page' } };
}

/** On Target.setDiscoverTargets the browser announces one page in each of two contexts, then answers. */
function announcesTwoContexts(message: Record<string, unknown>): Record<string, unknown>[] {
  if (message.method !== 'Target.setDiscoverTargets') return [];
  return [
    { method: 'Target.targetCreated', params: targetInfo('PAGE-A', 'CTX-A') },
    { method: 'Target.targetCreated', params: targetInfo('PAGE-B', 'CTX-B') },
    { id: message.id, result: {} },
  ];
}

describe('CdpRelay', () => {
  const browsers: FakeBrowser[] = [];
  const relays: { close(): Promise<void> }[] = [];

  async function startBrowser(
    respond?: (message: Record<string, unknown>) => Record<string, unknown>[],
  ): Promise<FakeBrowser> {
    const browser = new FakeBrowser(respond);
    await browser.start();
    browsers.push(browser);
    return browser;
  }

  async function openRelay(
    browser: FakeBrowser,
    contextId: string,
    allowFrom = '127.0.0.1',
  ): Promise<{ target: string; close(): Promise<void> }> {
    const relay = await CdpRelay.open({ browserUrl: browser.url, contextId, allowFrom });
    relays.push(relay);
    return relay;
  }

  afterEach(async () => {
    await Promise.all(relays.splice(0).map((relay) => relay.close()));
    await Promise.all(browsers.splice(0).map((browser) => browser.stop()));
  });

  it('listens on the fixed render address of the server', async () => {
    const relay = await openRelay(await startBrowser(), 'CTX-A');
    expect(relay.target).toBe(`${RENDER_SERVER_ADDRESS}:${portOf(relay.target)}`);
    expect(portOf(relay.target)).toBeGreaterThan(0);
  });

  it('names in /json/version the Host it was asked on', async () => {
    const relay = await openRelay(await startBrowser(), 'CTX-A');
    const { status, body } = await get(portOf(relay.target), '/json/version', { Host: '198.19.0.2:9222' });
    expect(status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({
      Browser: 'Fake/1',
      webSocketDebuggerUrl: 'ws://198.19.0.2:9222/devtools/browser/abc',
    });
  });

  it('refuses a connection that is not from allowFrom', async () => {
    const relay = await openRelay(await startBrowser(), 'CTX-A', '10.255.255.1');
    expect((await get(portOf(relay.target), '/json/version')).status).toBe(403);
    expect(await TestClient.connect(portOf(relay.target))).toBe(403);
  });

  it('sends a message that arrives before the upstream is open, scoped to the context', async () => {
    const browser = await startBrowser((message) => [{ id: message.id, result: {} }]);
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    client.send({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } });
    await client.reply(1);
    expect(browser.received).toEqual([
      { id: 1, method: 'Target.createTarget', params: { url: 'about:blank', browserContextId: 'CTX-A' } },
    ]);
  });

  it('answers a command the scope settles itself, without asking the browser', async () => {
    const browser = await startBrowser();
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    client.send({ id: 2, method: 'Target.getBrowserContexts' });
    expect((await client.reply(2)).result).toEqual({ browserContextIds: ['CTX-A'] });
    expect(browser.received).toEqual([]);
  });

  it('shows two relays on two context ids only their own targets', async () => {
    const browser = await startBrowser(announcesTwoContexts);
    const [relayA, relayB] = [await openRelay(browser, 'CTX-A'), await openRelay(browser, 'CTX-B')];
    const clientA = (await TestClient.connect(portOf(relayA.target))) as TestClient;
    const clientB = (await TestClient.connect(portOf(relayB.target))) as TestClient;
    clientA.send({ id: 1, method: 'Target.setDiscoverTargets', params: { discover: true } });
    clientB.send({ id: 1, method: 'Target.setDiscoverTargets', params: { discover: true } });
    await Promise.all([clientA.reply(1), clientB.reply(1)]);
    const seen = (client: TestClient): unknown[] =>
      client.messages
        .filter((message) => message.method)
        .map((message) => (message.params as { targetInfo: { targetId: string } }).targetInfo.targetId);
    expect(seen(clientA)).toEqual(['PAGE-A']);
    expect(seen(clientB)).toEqual(['PAGE-B']);
  });

  it('resumes and detaches a target of another context that the browser attached to the client', async () => {
    const browser = await startBrowser((message) =>
      message.method === 'Target.setAutoAttach'
        ? [
            {
              method: 'Target.attachedToTarget',
              params: { sessionId: 'S-FOREIGN', waitingForDebugger: true, ...targetInfo('PAGE-B', 'CTX-B') },
            },
            { id: message.id, result: {} },
          ]
        : [{ id: message.id, result: {} }],
    );
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    client.send({ id: 1, method: 'Target.setAutoAttach', params: { autoAttach: true, waitForDebuggerOnStart: true } });
    await client.reply(1);
    client.send({ id: 2, method: 'Browser.getVersion' });
    await client.reply(2);
    expect(client.messages.filter((message) => message.method)).toEqual([]);
    expect(browser.received.slice(1, 3).map((message) => [message.method, message.sessionId])).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-FOREIGN'],
      ['Target.detachFromTarget', undefined],
    ]);
  });

  it('closes a connection whose client announces a frame far larger than a command', async () => {
    const browser = await startBrowser();
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    const header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(2n ** 40n, 2);
    client.sendRaw(Buffer.concat([header, Buffer.from([1, 2, 3, 4])]));
    await client.closed;
    await browser.noConnections();
    expect(browser.received).toEqual([]);
  });

  it('ends every connection and the server before close() returns', async () => {
    const browser = await startBrowser((message) => [{ id: message.id, result: {} }]);
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    client.send({ id: 1, method: 'Browser.getVersion' });
    await client.reply(1);
    await relay.close();
    await client.closed;
    await browser.noConnections();
    await expect(get(portOf(relay.target), '/json/version')).rejects.toThrow();
  });
});
