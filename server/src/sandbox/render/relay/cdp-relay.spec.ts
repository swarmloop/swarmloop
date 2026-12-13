import { CdpRelay } from './cdp-relay';
import { FakeBrowser, get, startThreadFromSource, TestClient, ThreadAsker, type Reply } from './cdp-relay.spec-helpers';
import { RENDER_SERVER_ADDRESS } from './listener';

function portOf(target: string): number {
  return Number(target.slice(target.lastIndexOf(':') + 1));
}

function targetInfo(targetId: string, browserContextId: string, type = 'page'): Record<string, unknown> {
  return { targetInfo: { targetId, browserContextId, type } };
}

/** On Target.setDiscoverTargets the browser announces one page in each of two contexts, then answers. */
function announcesTwoContexts(message: Record<string, unknown>): Record<string, unknown>[] {
  if (message.method !== 'Target.setDiscoverTargets') return [];
  return [
    { method: 'Target.targetCreated', params: targetInfo('PAGE-A', 'CTX-A', 'service_worker') },
    { method: 'Target.targetCreated', params: targetInfo('PAGE-B', 'CTX-B', 'service_worker') },
    { id: message.id, result: {} },
  ];
}

/** Like a browser with auto-attach: Target.createTarget makes PAGE-1, attached to every connection before its creator's reply. */
function createsPageForAll(message: Record<string, unknown>): Reply[] {
  const result = (value: Record<string, unknown>): Reply => ({ id: message.id, result: value });
  switch (message.method) {
    case 'Target.createTarget':
      return [
        (connection) => ({
          method: 'Target.attachedToTarget',
          params: { sessionId: `S-${connection}`, waitingForDebugger: true, ...targetInfo('PAGE-1', 'CTX-A') },
        }),
        result({ targetId: 'PAGE-1' }),
      ];
    case 'Target.getTargets':
      return [result({ targetInfos: [{ targetId: 'PAGE-1', browserContextId: 'CTX-A' }] })];
    default:
      return [result({})];
  }
}

/**
 * A browser with auto-attach that makes a page for each Target.createTarget, named by its url: the page is attached to every
 * connection before the creator's reply, which it never sends for the url that stays silent. Page.enable on a page's session
 * answers with its load event; Target.setDiscoverTargets attaches every connection to a page that no create made.
 */
function createsPagesByUrl(silentUrl: string): (message: Record<string, unknown>) => Reply[] {
  return (message) => {
    const result: Reply = { id: message.id, sessionId: message.sessionId, result: {} };
    const attach =
      (page: string, session: string): Reply =>
      (connection) => ({
        method: 'Target.attachedToTarget',
        params: { sessionId: `S-${session}-${connection}`, waitingForDebugger: true, ...targetInfo(page, 'CTX-A') },
      });
    switch (message.method) {
      case 'Target.createTarget': {
        const url = String((message.params as { url: string }).url);
        const replies = [attach(`PAGE-${url}`, url)];
        return url === silentUrl ? replies : [...replies, { id: message.id, result: { targetId: `PAGE-${url}` } }];
      }
      case 'Target.setDiscoverTargets':
        return [attach('PAGE-LOOSE', 'LOOSE'), result];
      case 'Page.enable':
        return [{ method: 'Page.loadEventFired', sessionId: message.sessionId, params: {} }, result];
      default:
        return [result];
    }
  };
}

describe('CdpRelay', () => {
  const browsers: FakeBrowser[] = [];
  const relays: { close(): Promise<void> }[] = [];
  const askers: ThreadAsker[] = [];

  async function startBrowser(respond?: ConstructorParameters<typeof FakeBrowser>[0]): Promise<FakeBrowser> {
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
    const relay = await CdpRelay.open({ browserUrl: browser.url, contextId, allowFrom }, startThreadFromSource);
    relays.push(relay);
    return relay;
  }

  afterEach(async () => {
    await Promise.all(askers.splice(0).map((asker) => asker.stop()));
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

  it('shows two connections on one relay only their own targets', async () => {
    const browser = await startBrowser(createsPageForAll);
    const relay = await openRelay(browser, 'CTX-A');
    const attachParams = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    const clientA = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientA.send({ id: 1, method: 'Target.setAutoAttach', params: attachParams });
    await clientA.reply(1);
    const clientB = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientB.send({ id: 1, method: 'Target.setAutoAttach', params: attachParams });
    await clientB.reply(1);

    clientA.send({ id: 2, method: 'Target.createTarget', params: { url: 'about:blank' } });
    await clientA.reply(2);
    expect(clientA.messages.slice(1).map((message) => message.method ?? message.id)).toEqual([
      'Target.attachedToTarget',
      2,
    ]);

    clientB.send({ id: 2, method: 'Target.getTargets' });
    expect((await clientB.reply(2)).result).toEqual({ targetInfos: [] });
    expect(clientB.messages.filter((message) => message.method)).toEqual([]);
    await browser.receivedMatching((m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === 'S-1');
    await browser.receivedMatching(
      (m) => m.method === 'Target.detachFromTarget' && (m.params as { sessionId?: string }).sessionId === 'S-1',
    );

    await relay.close();
    await browser.noConnections();
  });

  it('gives each of several connections creating pages at once its own events, while another create still waits', async () => {
    const browser = await startBrowser(createsPagesByUrl('A'));
    const relay = await openRelay(browser, 'CTX-A');
    const attachParams = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    const clients: TestClient[] = [];
    // Each connection opens after the one before it answered, so the browser numbers them A=0, B=1, C=2.
    for (let opened = 0; opened < 3; opened++) {
      const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
      client.send({ id: 1, method: 'Target.setAutoAttach', params: attachParams });
      await client.reply(1);
      clients.push(client);
    }
    const [clientA, clientB, clientC] = clients;

    clientA.send({ id: 2, method: 'Target.createTarget', params: { url: 'A' } });
    clientB.send({ id: 2, method: 'Target.createTarget', params: { url: 'B' } });
    clientC.send({ id: 2, method: 'Target.createTarget', params: { url: 'C' } });
    await Promise.all([clientB.reply(2), clientC.reply(2)]);
    clientA.send({ id: 3, method: 'Target.setDiscoverTargets', params: { discover: true } });
    await clientA.reply(3);
    clientB.send({ id: 3, method: 'Page.enable', sessionId: 'S-B-1' });
    clientC.send({ id: 3, method: 'Page.enable', sessionId: 'S-C-2' });
    await Promise.all([clientB.reply(3), clientC.reply(3)]);
    // A client's own socket is ordered: the answer to this command comes after everything the browser sent it before.
    for (const client of [clientB, clientC, clientA]) {
      client.send({ id: 4, method: 'Browser.getVersion' });
      await client.reply(4);
    }

    const seenBy = (client: TestClient): unknown[] =>
      client.messages.map((message) => [message.method ?? message.id, message.sessionId]);
    expect(seenBy(clientB)).toEqual([
      [1, undefined],
      ['Target.attachedToTarget', undefined],
      [2, undefined],
      ['Page.loadEventFired', 'S-B-1'],
      [3, 'S-B-1'],
      [4, undefined],
    ]);
    expect(seenBy(clientC)).toEqual([
      [1, undefined],
      ['Target.attachedToTarget', undefined],
      [2, undefined],
      ['Page.loadEventFired', 'S-C-2'],
      [3, 'S-C-2'],
      [4, undefined],
    ]);
    expect(clientA.messages.filter((message) => message.method)).toEqual([]);

    // A page that is not a connection's own is resumed and detached by it at once, while A's create still waits; A holds
    // only the page that nobody owns, for its own create.
    const sessions = (method: string): string[] =>
      browser.received
        .filter((message) => message.method === method)
        .map((message) => (message.sessionId ?? (message.params as { sessionId: string }).sessionId) as string)
        .sort();
    const foreign = ['S-A-1', 'S-A-2', 'S-B-0', 'S-B-2', 'S-C-0', 'S-C-1', 'S-LOOSE-1', 'S-LOOSE-2'];
    expect(sessions('Runtime.runIfWaitingForDebugger')).toEqual(foreign);
    expect(sessions('Target.detachFromTarget')).toEqual(foreign);
  });

  it('never lets a connection close or keep a page another connection claimed after both were shown it', async () => {
    const browser = await startBrowser((message) => {
      const result: Reply = { id: message.id, result: {} };
      if (message.method === 'Target.setDiscoverTargets') {
        const shown: Reply = (connection) => ({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `S-${connection}`,
            waitingForDebugger: false,
            ...targetInfo('PAGE-1', 'CTX-A', 'service_worker'),
          },
        });
        return [shown, result];
      }
      if (message.method === 'Page.enable' && message.sessionId === 'S-0') {
        // The page's own session reports it: the connection of that session claims the page.
        const claimed = {
          method: 'Target.attachedToTarget',
          sessionId: 'S-0',
          params: {
            sessionId: 'S-0-child',
            waitingForDebugger: false,
            ...targetInfo('PAGE-1', 'CTX-A', 'service_worker'),
          },
        };
        return [claimed, result];
      }
      return [result];
    });
    const relay = await openRelay(browser, 'CTX-A');
    const clientA = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientA.send({ id: 1, method: 'Browser.getVersion' });
    await clientA.reply(1);
    const clientB = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientB.send({ id: 1, method: 'Browser.getVersion' });
    await clientB.reply(1);

    clientA.send({ id: 2, method: 'Target.setDiscoverTargets', params: { discover: true } });
    await Promise.all([clientA.event('Target.attachedToTarget'), clientB.event('Target.attachedToTarget')]);
    clientA.send({ id: 3, method: 'Page.enable', sessionId: 'S-0' });
    await clientA.reply(3);

    expect(await clientB.event('Target.detachedFromTarget')).toEqual({
      method: 'Target.detachedFromTarget',
      params: { sessionId: 'S-1', targetId: 'PAGE-1' },
    });
    await browser.receivedMatching(
      (m) => m.method === 'Target.detachFromTarget' && (m.params as { sessionId?: string }).sessionId === 'S-1',
    );
    clientB.send({ id: 2, method: 'Target.closeTarget', params: { targetId: 'PAGE-1' } });
    expect(((await clientB.reply(2)).error as { message: string }).message).toContain('not one of this connection');
    clientB.send({ id: 3, method: 'Target.disposeBrowserContext', params: { browserContextId: 'CTX-A' } });
    await clientB.reply(3);
    clientB.send({ id: 4, method: 'Browser.getVersion' });
    await clientB.reply(4);
    expect(browser.received.filter((message) => message.method === 'Target.closeTarget')).toEqual([]);

    expect(clientA.messages.filter((message) => message.method === 'Target.detachedFromTarget')).toEqual([]);
    expect(clientA.messages.filter((message) => message.method === 'Target.attachedToTarget')).toHaveLength(2);
  });

  it('never passes a connection a message of the session of a page the relay hid from it', async () => {
    const browser = await startBrowser((message) => {
      const result: Reply = { id: message.id, result: {} };
      if (message.method === 'Target.setDiscoverTargets') {
        const shown: Reply = (connection) => ({
          method: 'Target.attachedToTarget',
          params: {
            sessionId: `S-${connection}`,
            waitingForDebugger: false,
            ...targetInfo('PAGE-1', 'CTX-A', 'service_worker'),
          },
        });
        return [shown, result];
      }
      if (message.method === 'Page.enable' && message.sessionId === 'S-0') {
        const claimed = {
          method: 'Target.attachedToTarget',
          sessionId: 'S-0',
          params: {
            sessionId: 'S-0-child',
            waitingForDebugger: false,
            ...targetInfo('PAGE-1', 'CTX-A', 'service_worker'),
          },
        };
        return [claimed, result];
      }
      if (message.method === 'Network.enable' && message.sessionId === 'S-0') {
        // The browser answers a session of each connection: the event and a reply that no command of the other asked for.
        const response: Reply = (connection) => ({
          method: 'Network.responseReceived',
          sessionId: `S-${connection}`,
          params: { requestId: 'R-1', response: { url: 'http://app/swarmloop-api/runs', status: 200 } },
        });
        const stray: Reply = (connection) => ({ id: 77, sessionId: `S-${connection}`, result: {} });
        return [response, stray, result];
      }
      return [result];
    });
    const relay = await openRelay(browser, 'CTX-A');
    const clientA = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientA.send({ id: 1, method: 'Browser.getVersion' });
    await clientA.reply(1);
    const clientB = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientB.send({ id: 1, method: 'Browser.getVersion' });
    await clientB.reply(1);

    clientA.send({ id: 2, method: 'Target.setDiscoverTargets', params: { discover: true } });
    await Promise.all([clientA.event('Target.attachedToTarget'), clientB.event('Target.attachedToTarget')]);
    clientA.send({ id: 3, method: 'Page.enable', sessionId: 'S-0' });
    await clientA.reply(3);
    await clientB.event('Target.detachedFromTarget');

    clientA.send({ id: 4, method: 'Network.enable', sessionId: 'S-0' });
    await clientA.reply(4);
    await clientA.event('Network.responseReceived');
    await clientA.reply(77);
    // B's own socket is ordered: the answer to this command comes after everything the browser sent B before it.
    clientB.send({ id: 5, method: 'Browser.getVersion' });
    await clientB.reply(5);

    expect(clientB.messages.filter((message) => message.sessionId === 'S-1')).toEqual([]);
    expect(clientB.messages.filter((message) => message.method === 'Network.responseReceived')).toEqual([]);
    expect(clientB.messages.filter((message) => message.id === 77)).toEqual([]);
    expect((await clientA.event('Network.responseReceived')).sessionId).toBe('S-0');
    expect((await clientA.reply(77)).sessionId).toBe('S-0');

    await relay.close();
    await browser.noConnections();
  });

  it('gives the events of a page attached while its create waits only to its creator, in order', async () => {
    const browser = await startBrowser((message) => {
      const result: Reply = { id: message.id, result: {} };
      if (message.method !== 'Target.createTarget') return [result];
      const attached: Reply = (connection) => ({
        method: 'Target.attachedToTarget',
        params: { sessionId: `S-${connection}`, waitingForDebugger: true, ...targetInfo('PAGE-1', 'CTX-A') },
      });
      const requested: Reply = (connection) => ({
        method: 'Network.requestWillBeSent',
        sessionId: `S-${connection}`,
        params: { requestId: 'R-1' },
      });
      return [attached, requested, { id: message.id, result: { targetId: 'PAGE-1' } }];
    });
    const relay = await openRelay(browser, 'CTX-A');
    const attachParams = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    const clientA = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientA.send({ id: 1, method: 'Target.setAutoAttach', params: attachParams });
    await clientA.reply(1);
    const clientB = (await TestClient.connect(portOf(relay.target))) as TestClient;
    clientB.send({ id: 1, method: 'Target.setAutoAttach', params: attachParams });
    await clientB.reply(1);

    clientA.send({ id: 2, method: 'Target.createTarget', params: { url: 'about:blank' } });
    await clientA.reply(2);
    expect(clientA.messages.slice(1).map((message) => [message.method ?? message.id, message.sessionId])).toEqual([
      ['Target.attachedToTarget', undefined],
      ['Network.requestWillBeSent', 'S-0'],
      [2, undefined],
    ]);

    // B's own socket is ordered: the answer to this command comes after everything the browser sent B before it.
    clientB.send({ id: 2, method: 'Browser.getVersion' });
    await clientB.reply(2);
    expect(clientB.messages.filter((message) => message.method)).toEqual([]);
    expect(clientB.messages.filter((message) => message.sessionId === 'S-1')).toEqual([]);

    await relay.close();
    await browser.noConnections();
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

  it('ends a connection whose upstream is still being opened before close() returns', async () => {
    const browser = await startBrowser();
    browser.stallUpgrades();
    const relay = await openRelay(browser, 'CTX-A');
    const client = (await TestClient.connect(portOf(relay.target))) as TestClient;
    await browser.upgradeRequested();
    await relay.close();
    await client.closed;
  });

  it("answers a client while the server's main thread is blocked", async () => {
    const relay = await openRelay(await startBrowser(), 'CTX-A');
    const asker = new ThreadAsker(portOf(relay.target));
    askers.push(asker);
    await asker.ready();
    expect(asker.askWhileBlocked(5_000)).toBe('answered');
    expect(JSON.parse(asker.answer())).toEqual({ id: 1, result: { browserContextIds: ['CTX-A'] } });
  });
});
