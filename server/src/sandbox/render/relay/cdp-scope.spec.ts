import {
  createScope,
  fromBrowser,
  fromClient,
  takeReleased,
  takeUpstream,
  type CdpMessage,
  type CdpScope,
} from './cdp-scope';
import { TargetOwners } from './target-owners';

const CONTEXT = 'CTX-1';

function newScope(contextId = CONTEXT, owners = new TargetOwners()): CdpScope {
  return createScope(contextId, owners);
}

function info(targetId: string, browserContextId: string | undefined, type = 'page'): Record<string, unknown> {
  return { targetInfo: { targetId, browserContextId, type } };
}

/** The scope has the target as its own, as a page it created is: only an owned page is shown to a connection. */
function attach(scope: CdpScope, targetId: string, sessionId: string): void {
  scope.owners.claim(targetId, scope);
  const event = { method: 'Target.attachedToTarget', params: { sessionId, ...info(targetId, CONTEXT) } };
  expect(fromBrowser(event, scope)).toEqual(event);
}

describe('fromClient', () => {
  it('forces Target.createTarget into the context', () => {
    const outcome = fromClient({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } }, newScope());
    expect(outcome.upstream).toEqual([
      { id: 1, method: 'Target.createTarget', params: { url: 'about:blank', browserContextId: CONTEXT } },
    ]);
  });

  it('accepts its own context id and refuses another in Target.createTarget', () => {
    const scope = newScope();
    const own = fromClient({ id: 1, method: 'Target.createTarget', params: { browserContextId: CONTEXT } }, scope);
    expect(own.upstream).toHaveLength(1);
    const other = fromClient({ id: 2, method: 'Target.createTarget', params: { browserContextId: 'OTHER' } }, scope);
    expect(other.upstream).toEqual([]);
    expect(other.reply?.error?.message).toContain('browser context');
  });

  it('answers Target.createBrowserContext with the context id', () => {
    const outcome = fromClient({ id: 3, method: 'Target.createBrowserContext' }, newScope());
    expect(outcome).toEqual({ upstream: [], reply: { id: 3, result: { browserContextId: CONTEXT } } });
  });

  it('answers Target.getBrowserContexts with the context id only', () => {
    const outcome = fromClient({ id: 4, method: 'Target.getBrowserContexts' }, newScope());
    expect(outcome.reply?.result).toEqual({ browserContextIds: [CONTEXT] });
  });

  it('answers Browser.close without sending it upstream', () => {
    const outcome = fromClient({ id: 5, method: 'Browser.close' }, newScope());
    expect(outcome).toEqual({ upstream: [], reply: { id: 5, result: {} } });
  });

  it('closes the targets of the context when it is disposed, and hides the replies', () => {
    const scope = newScope();
    for (const targetId of ['T1', 'T2']) {
      scope.owners.claim(targetId, scope);
      fromBrowser({ method: 'Target.targetCreated', params: info(targetId, CONTEXT) }, scope);
    }
    const outcome = fromClient(
      { id: 6, method: 'Target.disposeBrowserContext', params: { browserContextId: CONTEXT } },
      scope,
    );
    expect(outcome.upstream.map((m) => [m.method, m.params])).toEqual([
      ['Target.closeTarget', { targetId: 'T1' }],
      ['Target.closeTarget', { targetId: 'T2' }],
    ]);
    expect(outcome.reply).toEqual({ id: 6, result: {} });
    for (const sent of outcome.upstream) {
      expect(fromBrowser({ id: sent.id, result: { success: true } }, scope)).toBeNull();
    }
  });

  it('refuses to dispose another context', () => {
    const outcome = fromClient(
      { id: 7, method: 'Target.disposeBrowserContext', params: { browserContextId: 'OTHER' } },
      newScope(),
    );
    expect(outcome.upstream).toEqual([]);
    expect(outcome.reply?.error).toBeDefined();
  });

  it('refuses a command on a target of another context', () => {
    const scope = newScope();
    scope.owners.claim('OWN', scope);
    fromBrowser({ method: 'Target.targetCreated', params: info('OWN', CONTEXT) }, scope);
    expect(
      fromClient({ id: 8, method: 'Target.attachToTarget', params: { targetId: 'OWN' } }, scope).upstream,
    ).toHaveLength(1);
    const foreign = fromClient({ id: 9, method: 'Target.attachToTarget', params: { targetId: 'FOREIGN' } }, scope);
    expect(foreign.upstream).toEqual([]);
    expect(foreign.reply).toMatchObject({ id: 9, error: { message: expect.stringContaining('target') } });
  });

  it('refuses a command on a session of another context and echoes the session', () => {
    const scope = newScope();
    attach(scope, 'OWN', 'S-OWN');
    expect(fromClient({ id: 10, sessionId: 'S-OWN', method: 'Page.enable' }, scope).upstream).toHaveLength(1);
    const foreign = fromClient({ id: 11, sessionId: 'S-FOREIGN', method: 'Page.enable' }, scope);
    expect(foreign.upstream).toEqual([]);
    expect(foreign.reply).toMatchObject({ id: 11, sessionId: 'S-FOREIGN', error: {} });
  });

  it.each(['Browser.setWindowBounds', 'Browser.getWindowBounds'])(
    'passes %s only for a window of its own targets',
    (method) => {
      const scope = newScope();
      const other = newScope('OTHER');
      attach(scope, 'OWN', 'S-OWN');
      fromBrowser(
        { method: 'Target.attachedToTarget', params: { sessionId: 'S-THEIRS', ...info('THEIRS', 'OTHER') } },
        other,
      );
      const lookup = { id: 30, sessionId: 'S-OWN', method: 'Browser.getWindowForTarget' };
      expect(fromClient(lookup, scope).upstream).toEqual([lookup]);
      const answer = { id: 30, sessionId: 'S-OWN', result: { windowId: 7, bounds: {} } };
      expect(fromBrowser(answer, scope)).toEqual(answer);
      fromClient({ id: 31, sessionId: 'S-THEIRS', method: 'Browser.getWindowForTarget' }, other);
      fromBrowser({ id: 31, sessionId: 'S-THEIRS', result: { windowId: 8, bounds: {} } }, other);

      const windowCommand = (windowId: number) => ({ id: 32, method, params: { windowId, bounds: {} } });
      expect(fromClient(windowCommand(7), scope).upstream).toHaveLength(1);
      for (const windowId of [8, 99]) {
        const refused = fromClient(windowCommand(windowId), scope);
        expect(refused.upstream).toEqual([]);
        expect(refused.reply?.error?.message).toContain('window');
      }
    },
  );

  it('learns no window from a failed or targetless Browser.getWindowForTarget', () => {
    const scope = newScope();
    attach(scope, 'OWN', 'S-OWN');
    fromClient({ id: 33, sessionId: 'S-OWN', method: 'Browser.getWindowForTarget' }, scope);
    fromBrowser({ id: 33, sessionId: 'S-OWN', error: { code: -32000, message: 'No window' } }, scope);
    fromClient({ id: 34, method: 'Browser.getWindowForTarget' }, scope);
    fromBrowser({ id: 34, result: { windowId: 5, bounds: {} } }, scope);
    const setBounds = (windowId: number) => ({ id: 35, method: 'Browser.setWindowBounds', params: { windowId } });
    expect(fromClient(setBounds(5), scope).upstream).toEqual([]);
    expect(fromClient(setBounds(0), scope).upstream).toEqual([]);
  });

  it('refuses Target.detachFromTarget for a session not of its own', () => {
    const scope = newScope();
    attach(scope, 'OWN', 'S-OWN');
    const detach = (sessionId: string) => ({ id: 36, method: 'Target.detachFromTarget', params: { sessionId } });
    expect(fromClient(detach('S-OWN'), scope).upstream).toHaveLength(1);
    const refused = fromClient(detach('S-FOREIGN'), scope);
    expect(refused.upstream).toEqual([]);
    expect(refused.reply?.error?.message).toContain('session');
  });

  it('passes a listed command of the browser upstream unchanged', () => {
    const command = { id: 12, method: 'Browser.getVersion' };
    expect(fromClient(command, newScope())).toEqual({ upstream: [command], reply: null });
  });

  it.each(['Target.exposeDevToolsProtocol', 'Target.attachToBrowserTarget', 'Browser.crash', 'SystemInfo.getInfo'])(
    'refuses %s, also with a session of its own',
    (method) => {
      const scope = newScope();
      attach(scope, 'OWN', 'S-OWN');
      const bare = fromClient({ id: 13, method, params: { targetId: 'OWN' } }, scope);
      expect(bare.upstream).toEqual([]);
      expect(bare.reply?.error?.message).toContain('not allowed');
      expect(fromClient({ id: 14, sessionId: 'S-OWN', method }, scope).upstream).toEqual([]);
    },
  );

  it('refuses a command it does not know without a session, and one that names no command', () => {
    const scope = newScope();
    expect(fromClient({ id: 15, method: 'Page.navigate', params: { url: 'about:blank' } }, scope).upstream).toEqual([]);
    expect(fromClient({ id: 16, result: {} }, scope).upstream).toEqual([]);
  });

  it.each([
    'Storage.getCookies',
    'Storage.setCookies',
    'Storage.clearCookies',
    'Browser.setPermission',
    'Browser.grantPermissions',
    'Browser.setDownloadBehavior',
  ])('refuses %s on another context and runs it in its own otherwise', (method) => {
    const scope = newScope();
    const foreign = fromClient({ id: 17, method, params: { browserContextId: 'OTHER' } }, scope);
    expect(foreign.upstream).toEqual([]);
    expect(foreign.reply?.error?.message).toContain('browser context');
    expect(fromClient({ id: 18, method, params: { browserContextId: CONTEXT } }, scope).upstream).toHaveLength(1);
    const unnamed = fromClient({ id: 19, method }, scope);
    expect(unnamed.upstream[0].params).toEqual({ browserContextId: CONTEXT });
  });
});

describe('fromBrowser', () => {
  it('keeps target events of the context and drops those of another', () => {
    const scope = newScope();
    scope.owners.claim('T1', scope);
    const own = { method: 'Target.targetCreated', params: info('T1', CONTEXT) };
    expect(fromBrowser(own, scope)).toEqual(own);
    expect(fromBrowser({ method: 'Target.targetCreated', params: info('T2', 'OTHER') }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetInfoChanged', params: info('T2', 'OTHER') }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetCreated', params: info('T3', undefined) }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetDestroyed', params: { targetId: 'T2' } }, scope)).toBeNull();
  });

  it('drops the attach of a target of another context and the events of its session', () => {
    const scope = newScope();
    const foreign = { method: 'Target.attachedToTarget', params: { sessionId: 'S2', ...info('T2', 'OTHER') } };
    expect(fromBrowser(foreign, scope)).toBeNull();
    expect(fromBrowser({ sessionId: 'S2', method: 'Page.loadEventFired', params: {} }, scope)).toBeNull();
  });

  it('resumes and detaches a session attached to a target of another context, and hides the replies', () => {
    const scope = newScope();
    const foreign = { method: 'Target.attachedToTarget', params: { sessionId: 'S2', ...info('T2', 'OTHER') } };
    expect(fromBrowser(foreign, scope)).toBeNull();
    const owed = takeUpstream(scope);
    expect(owed.map((m) => [m.method, m.sessionId, m.params])).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S2', {}],
      ['Target.detachFromTarget', undefined, { sessionId: 'S2' }],
    ]);
    expect(takeUpstream(scope)).toEqual([]);
    for (const sent of owed) expect(fromBrowser({ id: sent.id, result: {} }, scope)).toBeNull();
  });

  it('owes nothing for an attach to a target of the context', () => {
    const scope = newScope();
    attach(scope, 'T1', 'S1');
    expect(takeUpstream(scope)).toEqual([]);
  });

  it('passes the events of an attached session until it detaches', () => {
    const scope = newScope();
    attach(scope, 'T1', 'S1');
    const page = { sessionId: 'S1', method: 'Page.loadEventFired', params: {} };
    expect(fromBrowser(page, scope)).toEqual(page);
    const detach = { method: 'Target.detachedFromTarget', params: { sessionId: 'S1' } };
    expect(fromBrowser(detach, scope)).toEqual(detach);
    expect(fromBrowser(page, scope)).toBeNull();
    expect(fromBrowser(detach, scope)).toBeNull();
  });

  it('forgets a destroyed target', () => {
    const scope = newScope();
    scope.owners.claim('T1', scope);
    fromBrowser({ method: 'Target.targetCreated', params: info('T1', CONTEXT) }, scope);
    const destroyed = { method: 'Target.targetDestroyed', params: { targetId: 'T1' } };
    expect(fromBrowser(destroyed, scope)).toEqual(destroyed);
    expect(fromBrowser(destroyed, scope)).toBeNull();
  });

  it('filters the targets of the reply to Target.getTargets', () => {
    const scope = newScope();
    fromClient({ id: 20, method: 'Target.getTargets' }, scope);
    const reply: CdpMessage = {
      id: 20,
      result: {
        targetInfos: [
          { targetId: 'T1', browserContextId: CONTEXT },
          { targetId: 'T2', browserContextId: 'OTHER' },
          { targetId: 'T3' },
        ],
      },
    };
    expect(fromBrowser(reply, scope)?.result?.targetInfos).toEqual([{ targetId: 'T1', browserContextId: CONTEXT }]);
  });

  it('passes the reply to any other command', () => {
    const scope = newScope();
    const reply = { id: 21, result: { product: 'Chrome' } };
    expect(fromBrowser(reply, scope)).toEqual(reply);
  });
});

describe('two connections on one relay', () => {
  const attachEvent = (sessionId: string, targetId: string, extra: Record<string, unknown> = {}): CdpMessage => ({
    method: 'Target.attachedToTarget',
    params: {
      sessionId,
      waitingForDebugger: true,
      targetInfo: { targetId, browserContextId: CONTEXT, type: 'page', ...extra },
    },
  });

  function twoScopes(): [CdpScope, CdpScope] {
    const owners = new TargetOwners();
    return [newScope(CONTEXT, owners), newScope(CONTEXT, owners)];
  }

  const owedBy = (scope: CdpScope) => takeUpstream(scope).map((m) => [m.method, m.sessionId ?? m.params?.sessionId]);

  /** The scope creates a page and the browser answers; the page is the scope's own, and the others do not see it. */
  function ownPage(scope: CdpScope, targetId: string, others: CdpScope[] = []): void {
    fromClient({ id: 50, method: 'Target.createTarget', params: {} }, scope);
    fromBrowser({ id: 50, result: { targetId } }, scope);
    const created = { method: 'Target.targetCreated', params: info(targetId, CONTEXT) };
    expect(fromBrowser(created, scope)).toEqual(created);
    for (const other of others) expect(fromBrowser(created, other)).toBeNull();
  }

  it('holds the attach of a new page while a create waits, then gives it to its creator only', () => {
    const [a, b] = twoScopes();
    fromClient({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } }, a);
    const attachA = attachEvent('S-A', 'P1');
    const loadA = { sessionId: 'S-A', method: 'Page.loadEventFired', params: {} };
    expect(fromBrowser(attachA, a)).toBeNull();
    expect(fromBrowser(loadA, a)).toBeNull();
    expect(fromBrowser(attachEvent('S-B', 'P1'), b)).toBeNull();

    const created = { id: 1, result: { targetId: 'P1' } };
    expect(fromBrowser(created, a)).toEqual(created);
    expect(takeReleased(a)).toEqual([attachA, loadA]);
    expect(takeReleased(b)).toEqual([]);
    expect(takeUpstream(b).map((m) => [m.method, m.sessionId, m.params])).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-B', {}],
      ['Target.detachFromTarget', undefined, { sessionId: 'S-B' }],
    ]);
  });

  it('drops the later events of the other connection about a page that is not its own', () => {
    const [a, b] = twoScopes();
    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, a);
    fromBrowser(attachEvent('S-B', 'P1'), b);
    fromBrowser({ id: 1, result: { targetId: 'P1' } }, a);
    takeReleased(b);
    expect(fromBrowser({ sessionId: 'S-B', method: 'Page.loadEventFired', params: {} }, b)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetInfoChanged', params: info('P1', CONTEXT) }, b)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetDestroyed', params: { targetId: 'P1' } }, b)).toBeNull();
    const own = { sessionId: 'S-A', method: 'Page.loadEventFired', params: {} };
    fromBrowser(attachEvent('S-A', 'P1'), a);
    expect(fromBrowser(own, a)).toEqual(own);
  });

  it('sends the attach of a page that is already owned to its owner only, and resumes it for the other', () => {
    const [a, b] = twoScopes();
    ownPage(a, 'P1');
    const attachA = attachEvent('S-A', 'P1');
    expect(fromBrowser(attachA, a)).toEqual(attachA);
    expect(fromBrowser(attachEvent('S-B', 'P1'), b)).toBeNull();
    expect(takeUpstream(b).map((m) => m.method)).toEqual([
      'Runtime.runIfWaitingForDebugger',
      'Target.detachFromTarget',
    ]);
  });

  it('gives a popup of a page to the connection that owns the page', () => {
    const [a, b] = twoScopes();
    ownPage(a, 'P1');
    const popup = { method: 'Target.targetCreated', params: info('POP', CONTEXT) };
    (popup.params.targetInfo as Record<string, unknown>).openerId = 'P1';
    expect(fromBrowser(popup, a)).toEqual(popup);
    expect(fromBrowser(popup, b)).toBeNull();
  });

  it('gives a target attached on a session of a connection to that connection', () => {
    const [a, b] = twoScopes();
    attach(a, 'P1', 'S-A');
    const child = { sessionId: 'S-A', ...attachEvent('S-W', 'W') };
    expect(fromBrowser(child, a)).toEqual(child);
    const changed = { method: 'Target.targetInfoChanged', params: info('W', CONTEXT) };
    expect(fromBrowser(changed, a)).toEqual(changed);
    expect(fromBrowser(changed, b)).toBeNull();
  });

  it('shows a target no connection made to both connections, while no create waits', () => {
    const [a, b] = twoScopes();
    const worker = { method: 'Target.targetCreated', params: info('SW', CONTEXT, 'service_worker') };
    expect(fromBrowser(worker, a)).toEqual(worker);
    expect(fromBrowser(worker, b)).toEqual(worker);
  });

  it('never holds a target for a connection whose own create does not wait', () => {
    const [a, b] = twoScopes();
    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, a);
    expect(fromBrowser(attachEvent('S-B', 'P1'), b)).toBeNull();
    expect(owedBy(b)).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-B'],
      ['Target.detachFromTarget', 'S-B'],
    ]);
    const worker = { method: 'Target.targetCreated', params: info('SW', CONTEXT, 'service_worker') };
    expect(fromBrowser(worker, b)).toEqual(worker);
    expect(fromBrowser(worker, a)).toBeNull();
  });

  it('shows a page no connection owns to no connection, and resumes and detaches it without holding it', () => {
    const [a, b] = twoScopes();
    const created = { method: 'Target.targetCreated', params: info('P9', CONTEXT) };
    for (const [scope, sessionId] of [
      [a, 'S-A'],
      [b, 'S-B'],
    ] as const) {
      expect(fromBrowser(created, scope)).toBeNull();
      expect(fromBrowser(attachEvent(sessionId, 'P9'), scope)).toBeNull();
      expect(owedBy(scope)).toEqual([
        ['Runtime.runIfWaitingForDebugger', sessionId],
        ['Target.detachFromTarget', sessionId],
      ]);
      expect(takeReleased(scope)).toEqual([]);
    }

    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, a);
    expect(fromBrowser(attachEvent('S-A2', 'P9'), a)).toBeNull();
    expect(owedBy(a)).toEqual([]);
    fromBrowser({ id: 1, error: { code: -32000, message: 'No' } }, a);
    expect(takeReleased(a)).toEqual([]);
    expect(owedBy(a)).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-A2'],
      ['Target.detachFromTarget', 'S-A2'],
    ]);

    fromClient({ id: 20, method: 'Target.getTargets' }, a);
    const listed = fromBrowser(
      { id: 20, result: { targetInfos: [{ targetId: 'P9', browserContextId: CONTEXT, type: 'page' }] } },
      a,
    );
    expect(listed?.result?.targetInfos).toEqual([]);
    const refused = fromClient({ id: 21, method: 'Target.closeTarget', params: { targetId: 'P9' } }, a);
    expect(refused.upstream).toEqual([]);
    expect(refused.reply?.error?.message).toContain('target');
  });

  it('forgets a target no connection made once another connection claims it, and can no longer close it', () => {
    const [a, b] = twoScopes();
    for (const [scope, sessionId] of [
      [a, 'S-A'],
      [b, 'S-B'],
    ] as const) {
      const shown = attachEvent(sessionId, 'P1', { type: 'service_worker' });
      expect(fromBrowser(shown, scope)).toEqual(shown);
    }
    fromBrowser({ sessionId: 'S-A', ...attachEvent('S-A2', 'P1') }, a);

    expect(takeReleased(b)).toEqual([
      { method: 'Target.detachedFromTarget', params: { sessionId: 'S-B', targetId: 'P1' } },
    ]);
    expect(takeUpstream(b).map((m) => [m.method, m.params])).toEqual([
      ['Target.detachFromTarget', { sessionId: 'S-B' }],
    ]);
    const browserDetach = { method: 'Target.detachedFromTarget', params: { sessionId: 'S-B' } };
    expect(fromBrowser(browserDetach, b)).toBeNull();
    const close = fromClient({ id: 30, method: 'Target.closeTarget', params: { targetId: 'P1' } }, b);
    expect(close.upstream).toEqual([]);
    expect(close.reply?.error?.message).toContain('The target is not one of this connection');
    const dispose = { id: 31, method: 'Target.disposeBrowserContext', params: { browserContextId: CONTEXT } };
    expect(fromClient(dispose, b).upstream).toEqual([]);
    expect(takeReleased(a)).toEqual([]);
    expect(fromClient(dispose, a).upstream.map((m) => m.params)).toEqual([{ targetId: 'P1' }]);
  });

  it('shows a held target no connection made to both connections when the create fails', () => {
    const [a, b] = twoScopes();
    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, a);
    const worker = { method: 'Target.targetCreated', params: info('SW', CONTEXT, 'service_worker') };
    expect(fromBrowser(worker, a)).toBeNull();
    expect(fromBrowser(worker, b)).toEqual(worker);
    const failed = { id: 1, error: { code: -32000, message: 'No' } };
    expect(fromBrowser(failed, a)).toEqual(failed);
    expect(takeReleased(a)).toEqual([worker]);
    expect(takeReleased(b)).toEqual([]);
  });

  it('settles each page of two creates that wait at once, whichever reply comes first', () => {
    const [a, b] = twoScopes();
    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, a);
    fromClient({ id: 1, method: 'Target.createTarget', params: {} }, b);
    const [p1ForA, p1ForB] = [attachEvent('S-A1', 'P1'), attachEvent('S-B1', 'P1')];
    const [p2ForA, p2ForB] = [attachEvent('S-A2', 'P2'), attachEvent('S-B2', 'P2')];
    for (const [event, scope] of [
      [p1ForA, a],
      [p1ForB, b],
      [p2ForA, a],
      [p2ForB, b],
    ] as const) {
      expect(fromBrowser(event, scope)).toBeNull();
    }

    fromBrowser({ id: 1, result: { targetId: 'P1' } }, a);
    expect(takeReleased(a)).toEqual([p1ForA]);
    expect(takeReleased(b)).toEqual([]);
    expect(owedBy(b)).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-B1'],
      ['Target.detachFromTarget', 'S-B1'],
    ]);
    expect(owedBy(a)).toEqual([
      ['Runtime.runIfWaitingForDebugger', 'S-A2'],
      ['Target.detachFromTarget', 'S-A2'],
    ]);

    fromBrowser({ id: 1, result: { targetId: 'P2' } }, b);
    expect(takeReleased(b)).toEqual([p2ForB]);
    expect(takeReleased(a)).toEqual([]);
    expect(owedBy(a)).toEqual([]);
    expect(owedBy(b)).toEqual([]);
  });

  it('keeps the pages of the other connection out of Target.getTargets, and refuses a command naming them', () => {
    const [a, b] = twoScopes();
    ownPage(a, 'P1');
    ownPage(b, 'P2');
    fromClient({ id: 20, method: 'Target.getTargets' }, b);
    const infos = [
      { targetId: 'P1', browserContextId: CONTEXT },
      { targetId: 'P2', browserContextId: CONTEXT },
      { targetId: 'SW', browserContextId: CONTEXT, type: 'service_worker' },
    ];
    const listed = fromBrowser({ id: 20, result: { targetInfos: infos } }, b);
    expect(listed?.result?.targetInfos).toEqual([infos[1], infos[2]]);
    const refused = fromClient({ id: 21, method: 'Target.attachToTarget', params: { targetId: 'P1' } }, b);
    expect(refused.upstream).toEqual([]);
    expect(refused.reply?.error?.message).toContain('target');
  });

  it('closes only its own pages when the context is disposed', () => {
    const [a, b] = twoScopes();
    ownPage(a, 'P1', [b]);
    ownPage(b, 'P2', [a]);
    const dispose = { id: 22, method: 'Target.disposeBrowserContext', params: { browserContextId: CONTEXT } };
    expect(fromClient(dispose, b).upstream.map((m) => m.params)).toEqual([{ targetId: 'P2' }]);
  });
});
