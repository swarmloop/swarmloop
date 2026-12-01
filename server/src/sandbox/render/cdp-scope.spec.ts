import { createScope, fromBrowser, fromClient, takeUpstream, type CdpMessage, type CdpScope } from './cdp-scope';

const CONTEXT = 'CTX-1';

function info(targetId: string, browserContextId: string | undefined): Record<string, unknown> {
  return { targetInfo: { targetId, browserContextId, type: 'page' } };
}

function attach(scope: CdpScope, targetId: string, sessionId: string): void {
  const event = { method: 'Target.attachedToTarget', params: { sessionId, ...info(targetId, CONTEXT) } };
  expect(fromBrowser(event, scope)).toEqual(event);
}

describe('fromClient', () => {
  it('forces Target.createTarget into the context', () => {
    const outcome = fromClient(
      { id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } },
      createScope(CONTEXT),
    );
    expect(outcome.upstream).toEqual([
      { id: 1, method: 'Target.createTarget', params: { url: 'about:blank', browserContextId: CONTEXT } },
    ]);
  });

  it('accepts its own context id and refuses another in Target.createTarget', () => {
    const scope = createScope(CONTEXT);
    const own = fromClient({ id: 1, method: 'Target.createTarget', params: { browserContextId: CONTEXT } }, scope);
    expect(own.upstream).toHaveLength(1);
    const other = fromClient({ id: 2, method: 'Target.createTarget', params: { browserContextId: 'OTHER' } }, scope);
    expect(other.upstream).toEqual([]);
    expect(other.reply?.error?.message).toContain('browser context');
  });

  it('answers Target.createBrowserContext with the context id', () => {
    const outcome = fromClient({ id: 3, method: 'Target.createBrowserContext' }, createScope(CONTEXT));
    expect(outcome).toEqual({ upstream: [], reply: { id: 3, result: { browserContextId: CONTEXT } } });
  });

  it('answers Target.getBrowserContexts with the context id only', () => {
    const outcome = fromClient({ id: 4, method: 'Target.getBrowserContexts' }, createScope(CONTEXT));
    expect(outcome.reply?.result).toEqual({ browserContextIds: [CONTEXT] });
  });

  it('answers Browser.close without sending it upstream', () => {
    const outcome = fromClient({ id: 5, method: 'Browser.close' }, createScope(CONTEXT));
    expect(outcome).toEqual({ upstream: [], reply: { id: 5, result: {} } });
  });

  it('closes the targets of the context when it is disposed, and hides the replies', () => {
    const scope = createScope(CONTEXT);
    fromBrowser({ method: 'Target.targetCreated', params: info('T1', CONTEXT) }, scope);
    fromBrowser({ method: 'Target.targetCreated', params: info('T2', CONTEXT) }, scope);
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
      createScope(CONTEXT),
    );
    expect(outcome.upstream).toEqual([]);
    expect(outcome.reply?.error).toBeDefined();
  });

  it('refuses a command on a target of another context', () => {
    const scope = createScope(CONTEXT);
    fromBrowser({ method: 'Target.targetCreated', params: info('OWN', CONTEXT) }, scope);
    expect(
      fromClient({ id: 8, method: 'Target.attachToTarget', params: { targetId: 'OWN' } }, scope).upstream,
    ).toHaveLength(1);
    const foreign = fromClient({ id: 9, method: 'Target.attachToTarget', params: { targetId: 'FOREIGN' } }, scope);
    expect(foreign.upstream).toEqual([]);
    expect(foreign.reply).toMatchObject({ id: 9, error: { message: expect.stringContaining('target') } });
  });

  it('refuses a command on a session of another context and echoes the session', () => {
    const scope = createScope(CONTEXT);
    attach(scope, 'OWN', 'S-OWN');
    expect(fromClient({ id: 10, sessionId: 'S-OWN', method: 'Page.enable' }, scope).upstream).toHaveLength(1);
    const foreign = fromClient({ id: 11, sessionId: 'S-FOREIGN', method: 'Page.enable' }, scope);
    expect(foreign.upstream).toEqual([]);
    expect(foreign.reply).toMatchObject({ id: 11, sessionId: 'S-FOREIGN', error: {} });
  });

  it('passes any other command upstream unchanged', () => {
    const command = { id: 12, method: 'Browser.getVersion' };
    expect(fromClient(command, createScope(CONTEXT))).toEqual({ upstream: [command], reply: null });
  });
});

describe('fromBrowser', () => {
  it('keeps target events of the context and drops those of another', () => {
    const scope = createScope(CONTEXT);
    const own = { method: 'Target.targetCreated', params: info('T1', CONTEXT) };
    expect(fromBrowser(own, scope)).toEqual(own);
    expect(fromBrowser({ method: 'Target.targetCreated', params: info('T2', 'OTHER') }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetInfoChanged', params: info('T2', 'OTHER') }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetCreated', params: info('T3', undefined) }, scope)).toBeNull();
    expect(fromBrowser({ method: 'Target.targetDestroyed', params: { targetId: 'T2' } }, scope)).toBeNull();
  });

  it('drops the attach of a target of another context and the events of its session', () => {
    const scope = createScope(CONTEXT);
    const foreign = { method: 'Target.attachedToTarget', params: { sessionId: 'S2', ...info('T2', 'OTHER') } };
    expect(fromBrowser(foreign, scope)).toBeNull();
    expect(fromBrowser({ sessionId: 'S2', method: 'Page.loadEventFired', params: {} }, scope)).toBeNull();
  });

  it('resumes and detaches a session attached to a target of another context, and hides the replies', () => {
    const scope = createScope(CONTEXT);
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
    const scope = createScope(CONTEXT);
    attach(scope, 'T1', 'S1');
    expect(takeUpstream(scope)).toEqual([]);
  });

  it('passes the events of an attached session until it detaches', () => {
    const scope = createScope(CONTEXT);
    attach(scope, 'T1', 'S1');
    const page = { sessionId: 'S1', method: 'Page.loadEventFired', params: {} };
    expect(fromBrowser(page, scope)).toEqual(page);
    const detach = { method: 'Target.detachedFromTarget', params: { sessionId: 'S1' } };
    expect(fromBrowser(detach, scope)).toEqual(detach);
    expect(fromBrowser(page, scope)).toBeNull();
    expect(fromBrowser(detach, scope)).toBeNull();
  });

  it('forgets a destroyed target', () => {
    const scope = createScope(CONTEXT);
    fromBrowser({ method: 'Target.targetCreated', params: info('T1', CONTEXT) }, scope);
    const destroyed = { method: 'Target.targetDestroyed', params: { targetId: 'T1' } };
    expect(fromBrowser(destroyed, scope)).toEqual(destroyed);
    expect(fromBrowser(destroyed, scope)).toBeNull();
  });

  it('filters the targets of the reply to Target.getTargets', () => {
    const scope = createScope(CONTEXT);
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
    const scope = createScope(CONTEXT);
    const reply = { id: 21, result: { product: 'Chrome' } };
    expect(fromBrowser(reply, scope)).toEqual(reply);
  });
});
