import type { TargetOwners } from './target-owners';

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

/** What one connection may see: one browser context and, within it, its own targets and the sessions attached to them. */
export interface CdpScope {
  contextId: string;
  /** What the connections of one relay know together: who owns a target. */
  owners: TargetOwners;
  /** Ids of Target.createTarget commands this connection sent and the browser has not answered. */
  pendingCreates: Set<number>;
  /** Events about a new target or its session that wait for this connection's own create to answer, in the order they came. */
  held: CdpMessage[];
  heldTargets: Set<string>;
  heldSessions: Set<string>;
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

export function createScope(contextId: string, owners: TargetOwners): CdpScope {
  return {
    contextId,
    owners,
    pendingCreates: new Set(),
    held: [],
    heldTargets: new Set(),
    heldSessions: new Set(),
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

/** A new page of this connection: the page it makes is its own, and this connection's events of new targets wait for the reply. */
function createPage(message: CdpMessage, scope: CdpScope): ClientOutcome {
  if (message.id !== undefined) scope.pendingCreates.add(message.id);
  return inOwnContext(message, scope);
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
      return createPage(message, scope);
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

/** The target and the session an event is about, when it names them. */
function aboutOf(message: CdpMessage): { targetId?: string; sessionId?: string } {
  const info = message.params?.targetInfo as { targetId?: string } | undefined;
  const targetId = message.params?.targetId ?? info?.targetId;
  const sessionId = message.params?.sessionId ?? message.sessionId;
  return {
    targetId: typeof targetId === 'string' ? targetId : undefined,
    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
  };
}

/** The event waits until this connection's own create answers: what it names is held with it. */
function hold(message: CdpMessage, scope: CdpScope): null {
  const { targetId, sessionId } = aboutOf(message);
  if (targetId) scope.heldTargets.add(targetId);
  if (sessionId) scope.heldSessions.add(sessionId);
  scope.held.push(message);
  return null;
}

function isHeld(message: CdpMessage, scope: CdpScope): boolean {
  const { targetId, sessionId } = aboutOf(message);
  return (
    (targetId !== undefined && scope.heldTargets.has(targetId)) ||
    (sessionId !== undefined && scope.heldSessions.has(sessionId))
  );
}

function targetEvent(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  if (!inContext(message.params, scope)) {
    releaseForeign(message, scope);
    return null;
  }
  const info = message.params?.targetInfo as { targetId: string; openerId?: string; type?: string };
  const owner = scope.owners.ownerOf(info);
  if (owner !== undefined && owner !== scope) {
    releaseForeign(message, scope);
    return null;
  }
  if (owner === undefined && message.sessionId) scope.owners.claim(info.targetId, scope);
  else if (owner === undefined && scope.pendingCreates.size > 0) return hold(message, scope);
  else if (owner === undefined && info.type === 'page') {
    // A page no connection owns, with no opener the relay knows and no create of this connection waiting: nobody's.
    releaseForeign(message, scope);
    return null;
  }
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

/** The targets of the reply that are in the context and are this connection's own, or no connection's and not a page. */
function ownTargetInfos(message: CdpMessage, scope: CdpScope): unknown[] {
  const infos = (message.result?.targetInfos ?? []) as { browserContextId?: string; targetId: string; type?: string }[];
  return infos.filter((info) => {
    if (info.browserContextId !== scope.contextId) return false;
    const owner = scope.owners.ownerOf(info);
    return owner === scope || (owner === undefined && info.type !== 'page');
  });
}

function reply(message: CdpMessage, id: number, scope: CdpScope): CdpMessage | null {
  if (scope.relayIds.delete(id)) return null;
  if (scope.pendingCreates.delete(id)) {
    const targetId = message.result?.targetId;
    if (typeof targetId === 'string') scope.owners.claim(targetId, scope);
    return message;
  }
  if (scope.pendingTargetLists.delete(id)) {
    return { ...message, result: { ...message.result, targetInfos: ownTargetInfos(message, scope) } };
  }
  const windowId = message.result?.windowId;
  if (scope.pendingWindowLookups.delete(id) && typeof windowId === 'number') scope.windows.add(windowId);
  return message;
}

/** The message to pass to the client, or null when the client must not see it. */
export function fromBrowser(message: CdpMessage, scope: CdpScope): CdpMessage | null {
  if (message.id === undefined && isHeld(message, scope)) return hold(message, scope);
  if (message.sessionId && !scope.sessions.has(message.sessionId)) return null;
  if (message.id !== undefined) return reply(message, message.id, scope);
  return event(message, scope);
}

/**
 * A target shown to this connection while it had no owner, and claimed by another connection since: the scope forgets it
 * and its sessions, so it can no longer name, close or dispose the page. The client is told its sessions detached.
 */
function forgetClaimedByOthers(scope: CdpScope): CdpMessage[] {
  const detached: CdpMessage[] = [];
  for (const targetId of [...scope.targets]) {
    const owner = scope.owners.ownerOf({ targetId });
    if (owner === undefined || owner === scope) continue;
    scope.targets.delete(targetId);
    for (const [sessionId, sessionTarget] of [...scope.sessions]) {
      if (sessionTarget !== targetId) continue;
      scope.sessions.delete(sessionId);
      scope.owed.push(relayCommand(scope, 'Target.detachFromTarget', { sessionId }));
      detached.push({ method: 'Target.detachedFromTarget', params: { sessionId, targetId } });
    }
  }
  return detached;
}

/** The events to pass to the client now: the targets it must forget, then the held events whose owner is known, in the order they came. */
export function takeReleased(scope: CdpScope): CdpMessage[] {
  const forgotten = forgetClaimedByOthers(scope);
  const held = scope.held.splice(0);
  scope.heldTargets.clear();
  scope.heldSessions.clear();
  return [...forgotten, ...held.flatMap((message) => fromBrowser(message, scope) ?? [])];
}

/** The commands owed to the browser by what fromBrowser has seen, once. */
export function takeUpstream(scope: CdpScope): CdpMessage[] {
  return scope.owed.splice(0);
}
