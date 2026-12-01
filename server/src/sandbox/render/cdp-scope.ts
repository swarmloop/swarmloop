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
  /** Ids of the commands the relay itself sent, whose replies the client never sees. */
  relayIds: Set<number>;
  nextRelayId: number;
  /** Commands the relay owes the browser after an event it hid; the relay takes them with takeUpstream. */
  owed: CdpMessage[];
}

/** The relay's own command ids start far above the ids a client counts up from. */
const RELAY_ID_START = 1_000_000_000;
const INVALID_PARAMS = -32602;

export function createScope(contextId: string): CdpScope {
  return {
    contextId,
    targets: new Set(),
    sessions: new Map(),
    pendingTargetLists: new Set(),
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

function createTarget(message: CdpMessage, scope: CdpScope): ClientOutcome {
  const asked = message.params?.browserContextId;
  if (asked !== undefined && asked !== scope.contextId) {
    return refuse(message, 'The browser context is not the one of this connection');
  }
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

function scopedCommand(message: CdpMessage, scope: CdpScope): ClientOutcome {
  switch (message.method) {
    case 'Target.createTarget':
      return createTarget(message, scope);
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
    case undefined:
    default:
      return pass(message);
  }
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
