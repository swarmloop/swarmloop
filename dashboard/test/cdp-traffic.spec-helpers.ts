import type { Phases } from './phase-lines.spec-helpers';

/** A CDP message of a worker's connection, as far as the watch of a navigation reads it. */
export interface CdpMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: { type?: string };
}

type Watcher = (direction: 'sent' | 'received', message: CdpMessage) => void;

/** The commands a connection sent that the browser has not answered yet, oldest first, each with when it was sent. */
class UnansweredCommands {
  private readonly pending = new Map<string, { method: string; sessionId: string; sentMs: number }>();

  note(direction: 'sent' | 'received', message: CdpMessage, atMs: number): void {
    if (message.id === undefined || message.sessionId === undefined) return;
    const key = `${message.sessionId}:${message.id}`;
    if (direction === 'received') this.pending.delete(key);
    else if (message.method !== undefined) {
      this.pending.set(key, { method: message.method, sessionId: message.sessionId, sentMs: atMs });
    }
  }

  /** The oldest command of the session that is still unanswered, or null when every one was answered. */
  oldestOf(sessionId: string | undefined): { method: string; sentMs: number } | null {
    for (const { method, sessionId: own, sentMs } of this.pending.values()) {
      if (own === sessionId) return { method, sentMs };
    }
    return null;
  }
}

/**
 * The CDP messages of one worker's connection to the browser, in both directions, as its transport passes them on (see
 * openTracedTransport). A test's page watches them for the navigation of its page, which is the one thing the page's own
 * events cannot say: whether its navigate command left the connection, whether the browser answered it, and whether the
 * browser's request event came back to the connection.
 */
export class CdpTraffic {
  private readonly watchers = new Set<Watcher>();

  note(direction: 'sent' | 'received', message: CdpMessage): void {
    for (const watcher of this.watchers) watcher(direction, message);
  }

  /**
   * Keeps in the phases (`browserNavigation`), counted in milliseconds from `since`, what the connection carried of the
   * last Page.navigate the test's page sent: the command, its answer and the first document request the browser reported
   * on that page's session. A later navigate replaces the one before. Returns the way to stop watching, which also keeps in
   * the phases (`unansweredCommand`) the oldest command of that page's session that the browser had not answered by then;
   * a test that sent no navigate gets none.
   */
  watchNavigation(phases: Phases, since: number): () => void {
    let navigate: { id?: number; sessionId?: string } | undefined;
    const unanswered = new UnansweredCommands();
    phases.browserNavigation = {};
    const elapsed = (): number => performance.now() - since;
    const watcher: Watcher = (direction, message) => {
      unanswered.note(direction, message, elapsed());
      if (direction === 'sent' && message.method === 'Page.navigate') {
        navigate = { id: message.id, sessionId: message.sessionId };
        phases.browserNavigation = { sentMs: elapsed() };
        return;
      }
      if (direction !== 'received' || !navigate || message.sessionId !== navigate.sessionId) return;
      const current = phases.browserNavigation ?? {};
      if (message.id !== undefined && message.id === navigate.id) {
        phases.browserNavigation = { ...current, answeredMs: elapsed() };
      } else if (
        message.method === 'Network.requestWillBeSent' &&
        message.params?.type === 'Document' &&
        current.requestMs === undefined
      ) {
        phases.browserNavigation = { ...current, requestMs: elapsed() };
      }
    };
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
      if (navigate) phases.unansweredCommand = unanswered.oldestOf(navigate.sessionId);
    };
  }
}
