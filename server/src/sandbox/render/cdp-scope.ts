/** A CDP message: a command, its reply or an event. */
export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
  sessionId?: string;
}

/** What the relay does with one client message: sends these upstream and/or answers the client at once. */
interface ClientOutcome {
  upstream: CdpMessage[];
  reply: CdpMessage | null;
}

/** What one client may see: one browser context, its targets and the sessions attached to them. */
export interface CdpScope {
  contextId: string;
  targets: Set<string>;
  /** Session id to the id of the target it is attached to. */
  sessions: Map<string, string>;
  /** Ids of Target.getTargets commands the client sent and the browser has not answered. */
  pendingTargetLists: Set<number>;
  /** Window ids the browser named for targets of this scope: the only windows its commands may name. */
  windows: Set<number>;
  /** Ids of Browser.getWindowForTarget commands for a target of this scope that the browser has not answered. */
  pendingWindowLookups: Set<number>;
  /** Ids of the commands the relay itself sent, whose replies the client never sees. */
  relayIds: Set<number>;
  nextRelayId: number;
  /** Commands the relay owes the browser after an event it hid; the relay takes them with takeUpstream. */
  owed: CdpMessage[];
}

/** The relay's own command ids start far above the ids a client counts up from. */
const RELAY_ID_START = 1_000_000_000;
const INVALID_PARAMS = -32602;

/** Commands of the browser's own domains that a client may send: what a driver needs to work in its one context. */
const BROWSER_COMMANDS = new Set([
  'Browser.getVersion',
  'Browser.close',
  'Browser.getWindowForTarget',
  'Browser.getWindowBounds',
  'Browser.setWindowBounds',
  'Target.setDiscoverTargets',
  'Target.setAutoAttach',
  'Target.autoAttachRelated',
  'Target.createTarget',
  'Target.createBrowserContext',
  'Target.disposeBrowserContext',
  'Target.getBrowserContexts',
  'Target.getTargets',
  'Target.getTargetInfo',
  'Target.attachToTarget',
  'Target.detachFromTarget',
  'Target.activateTarget',
  'Target.closeTarget',
]);

/** Commands on a browser context: they run in the context of this connection, whatever the client names. */
const CONTEXT_COMMANDS = new Set([
  'Browser.setDownloadBehavior',
  'Browser.setPermission',
  'Browser.grantPermissions',
  'Browser.resetPermissions',
  'Storage.getCookies',
  'Storage.setCookies',
  'Storage.clearCookies',
]);

/** A command of these domains reaches the browser itself, also when it comes with a session. */
const BROWSER_DOMAINS = /^(Browser|Target|Storage|SystemInfo)\./;

export function createScope(contextId: string): CdpScope {
  return {
    contextId,
    targets: new Set(),
    sessions: new Map(),
    pendingTargetLists: new Set(),
    windows: new Set(),
    pendingWindowLookups: new Set(),
    relayIds: new Set(),
    nextRelayId: RELAY_ID_START,
    owed: [],
  };
}

function refuse(message: CdpMessage, text: string): ClientOutcome {
  const reply: CdpMessage = { id: message.id, error: { code: INVALID_PARAMS, message: text } };
  if (message.sessionId) reply.sessionId = message.sessionId;
  return { upstream: [], reply };
}

function answer(message: CdpMessage, result: Record<string, unknown>): ClientOutcome {
  return { upstream: [], reply: { id: message.id, result } };
}

function pass(message: CdpMessage): ClientOutcome {
  return { upstream: [message], reply: null };
}

function inOwnContext(message: CdpMessage, scope: CdpScope): ClientOutcome {
  return pass({ ...message, params: { ...message.params, browserContextId: scope.contextId } });
}

/** A command of the relay's own: its id is kept out of the client's, and its reply is hidden. */
function relayCommand(
  scope: CdpScope,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
): CdpMessage {
  const id = scope.nextRelayId++;
  scope.relayIds.add(id);
  return sessionId ? { id, sessionId, method, params } : { id, method, params };
}

function disposeContext(message: CdpMessage, scope: CdpScope): ClientOutcome {
  if (message.params?.browserContextId !== scope.contextId) {
    return refuse(message, 'The browser context is not the one of this connection');
  }
  const upstream = [...scope.targets].map((targetId) => relayCommand(scope, 'Target.closeTarget', { targetId }));
  return { upstream, reply: { id: message.id, result: {} } };
}

function listTargets(message: CdpMessage, scope: CdpScope): ClientOutcome {
  if (message.id !== undefined) scope.pendingTargetLists.add(message.id);
  return pass(message);
}

/** A window lookup names a target of the scope or comes on one of its sessions, so the window it answers is the scope's own. */
function lookUpWindow(message: CdpMessage, scope: CdpScope): ClientOutcome {
  const namesTarget = typeof message.params?.targetId === 'string' || message.sessionId !== undefined;
  if (message.id !== undefined && namesTarget) scope.pendingWindowLookups.add(message.id);
  return pass(message);
}

function scopedCommand(message: CdpMessage, scope: CdpScope): ClientOutcome {
  switch (message.method) {
    case 'Target.createTarget':
      return inOwnContext(message, scope);
    case 'Target.createBrowserContext':
      return answer(message, { browserContextId: scope.contextId });
    case 'Target.disposeBrowserContext':
      return disposeContext(message, scope);
    case 'Target.getBrowserContexts':
      return answer(message, { browserContextIds: [scope.contextId] });
    case 'Browser.close':
      return answer(message, {});
    case 'Target.getTargets':
      return listTargets(message, scope);
    case 'Browser.getWindowForTarget':
      return lookUpWindow(message, scope);
    case undefined:
    default:
      return CONTEXT_COMMANDS.has(message.method ?? '') ? inOwnContext(message, scope) : pass(message);
  }
}

/** Whether the client may send this command: a command of the browser's own domains must be listed. */
function allowed(message: CdpMessage): boolean {
  const method = message.method;
  if (!method) return false;
  const browserLevel = !message.sessionId || BROWSER_DOMAINS.test(method);
  return !browserLevel || BROWSER_COMMANDS.has(method) || CONTEXT_COMMANDS.has(method);
}

/** The text that refuses a command naming a window or a session that is not of the scope, or null. */
function foreignObject(params: Record<string, unknown> | undefined, scope: CdpScope): string | null {
  const windowId = params?.windowId;
  if (windowId !== undefined && !scope.windows.has(windowId as number)) {
    return 'The window is not one of this connection';
  }
  const sessionId = params?.sessionId;
  if (typeof sessionId === 'string' && !scope.sessions.has(sessionId)) {
    return 'The session is not one of this connection';
  }
  return null;
}

/** The message to send upstream, or the reply that refuses or answers it here. */
export function fromClient(message: CdpMessage, scope: CdpScope): ClientOutcome {
  if (message.sessionId && !scope.sessions.has(message.sessionId)) {
    return refuse(message, 'The session is not one of this connection');
  }
  const targetId = message.params?.targetId;
  if (typeof targetId === 'string' && !scope.targets.has(targetId)) {
    return refuse(message, 'The target is not one of this connection');
  }
  const foreign = foreignObject(message.params, scope);
  if (foreign) return refuse(message, foreign);
  const contextId = message.params?.browserContextId;
  if (contextId !== undefined && contextId !== scope.contextId) {
    return refuse(message, 'The browser context is not the one of this connection');
  }
  if (!allowed(message)) return refuse(message, 'The command is not allowed on this connection');
  return scopedCommand(message, scope);
}

function inContext(params: Record<string, unknown> | undefined, scope: CdpScope): boolean {
  const info = params?.targetInfo as { browserContextId?: string } | undefined;
  return info?.browserContextId === scope.contextId;
}

/** The browser attached this connection to a target of another context and paused it: let it go. */
function releaseForeign(message: CdpMessage, scope: CdpScope): void {
  const sessionId = message.params?.sessionId;
  if (message.method !== 'Target.attachedToTarget' || typeof sessionId !== 'string') return;
  scope.owed.push(
    relayCommand(scope, 'Runtime.runIfWaitingForDebugger', {}, sessionId),
    relayCommand(scope, 'Target.detachFromTarget', { sessionId }),
  );
}

function targetEvent(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  if (!inContext(message.params, scope)) {
    releaseForeign(message, scope);
    return null;
  }
  const info = message.params?.targetInfo as { targetId: string };
  scope.targets.add(info.targetId);
  const sessionId = message.params?.sessionId;
  if (message.method === 'Target.attachedToTarget' && typeof sessionId === 'string') {
    scope.sessions.set(sessionId, info.targetId);
  }
  return message;
}

function detachedEvent(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  const sessionId = message.params?.sessionId;
  if (typeof sessionId !== 'string' || !scope.sessions.delete(sessionId)) return null;
  return message;
}

function destroyedEvent(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  const targetId = message.params?.targetId;
  if (typeof targetId !== 'string' || !scope.targets.has(targetId)) return null;
  if (message.method === 'Target.targetDestroyed') scope.targets.delete(targetId);
  return message;
}

function event(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  switch (message.method) {
    case 'Target.targetCreated':
    case 'Target.targetInfoChanged':
    case 'Target.attachedToTarget':
      return targetEvent(message, scope);
    case 'Target.detachedFromTarget':
      return detachedEvent(message, scope);
    case 'Target.targetDestroyed':
    case 'Target.targetCrashed':
      return destroyedEvent(message, scope);
    case undefined:
    default:
      return message;
  }
}

function reply(message: CdpMessage, id: number, scope: CdpScope): CdpMessage | null {
  if (scope.relayIds.delete(id)) return null;
  if (scope.pendingTargetLists.delete(id)) {
    const infos = (message.result?.targetInfos ?? []) as { browserContextId?: string }[];
    const targetInfos = infos.filter((info) => info.browserContextId === scope.contextId);
    return { ...message, result: { ...message.result, targetInfos } };
  }
  const windowId = message.result?.windowId;
  if (scope.pendingWindowLookups.delete(id) && typeof windowId === 'number') scope.windows.add(windowId);
  return message;
}

/** The message to pass to the client, or null when the client must not see it. */
export function fromBrowser(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  if (message.sessionId && !scope.sessions.has(message.sessionId)) return null;
  if (message.id !== undefined) return reply(message, message.id, scope);
  return event(message, scope);
}

/** The commands owed to the browser by what fromBrowser has seen, once. */
export function takeUpstream(scope: CdpScope): CdpMessage[] {
  return scope.owed.splice(0);
}
