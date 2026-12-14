import type { Reply } from './cdp-relay.spec-helpers';

type Json = Record<string, unknown>;

interface Page {
  id: string;
  openerId?: string;
  /** The session the browser attached this page to for each auto-attached connection, by the connection's position. */
  sessions: Map<number, string>;
  /** Sessions the browser attached the page to with waitForDebuggerOnStart and that have not resumed or detached since. */
  waiting: Set<string>;
  /** The last navigation the page was asked for, while it waits for the sessions in waiting. */
  navigation?: { connection: number; sessionId: string; loaderId: string; url: string };
}

/** The reply of one connection only: the other connections are not sent it. */
function to(connection: number, message: Json): Reply {
  return (other) => (other === connection ? message : undefined);
}

/**
 * Chrome's pages as the relay has to live with them, for a FakeBrowser: pass `respond` to it.
 * - A connection that sent Target.setAutoAttach with waitForDebuggerOnStart is attached to every new page, paused, with a
 *   session of its own named S-<page>-<connection>; a new page is announced to every such connection before its creator's reply.
 * - Runtime.evaluate of window.open on a page's session makes a popup page with openerId set to that page.
 * - Page.navigate is answered at once, but the page sends its navigation request (Network.requestWillBeSent, then
 *   Page.frameNavigated) only when every session that attached it paused has resumed or detached. A session another
 *   connection never lets go of keeps the navigation of the connection that wants it waiting for ever.
 * - Closing a page detaches each of its sessions and announces that the target is gone to every connection.
 */
export class BrowserPages {
  private readonly autoAttached = new Set<number>();
  private readonly pages = new Map<string, Page>();
  private readonly heldCreates = new Map<string, (message: Json) => boolean>();
  private readonly heldReplies: { until: (message: Json) => boolean; reply: Reply }[] = [];
  private created = 0;
  private navigations = 0;

  /** The reply of the Target.createTarget for this url is sent after the first message that matches, not at once. */
  holdCreateReply(url: string, until: (message: Json) => boolean): void {
    this.heldCreates.set(url, until);
  }

  /** The sessions that still keep the page from sending its navigation: attached to it paused, and neither resumed nor detached. */
  holding(targetId: string): string[] {
    return [...(this.pages.get(targetId)?.waiting ?? [])];
  }

  readonly respond = (message: Json, connection: number): Reply[] => {
    const due = this.heldReplies.filter((held) => held.until(message));
    for (const held of due) this.heldReplies.splice(this.heldReplies.indexOf(held), 1);
    return [...this.answer(message, connection), ...due.map((held) => held.reply)];
  };

  private answer(message: Json, connection: number): Reply[] {
    const params = (message.params ?? {}) as Json;
    const sessionId = message.sessionId as string | undefined;
    const result = (value: Json = {}): Reply => ({ id: message.id, sessionId, result: value });
    switch (message.method) {
      case 'Target.setAutoAttach':
        if (!sessionId && params.waitForDebuggerOnStart === true) this.autoAttached.add(connection);
        return [result()];
      case 'Target.createTarget':
        return this.create(message, connection, String(params.url));
      case 'Runtime.evaluate':
        return this.evaluate(message, result);
      case 'Runtime.runIfWaitingForDebugger':
        return [result(), ...this.letGo(String(sessionId))];
      case 'Target.detachFromTarget':
        return [result(), ...this.detach(connection, String(params.sessionId))];
      case 'Target.closeTarget':
        return this.close(message, String(params.targetId));
      case 'Page.navigate':
        return this.navigate(message, connection, result);
      default:
        return [result()];
    }
  }

  private create(message: Json, connection: number, url: string): Reply[] {
    const page = this.newPage();
    const created = to(connection, { id: message.id, result: { targetId: page.id } });
    const until = this.heldCreates.get(url);
    if (until) {
      this.heldReplies.push({ until, reply: created });
      return [this.attach(page)];
    }
    return [this.attach(page), created];
  }

  private evaluate(message: Json, result: (value?: Json) => Reply): Reply[] {
    const opener = this.pageOfSession(String(message.sessionId));
    const expression = String((message.params as Json | undefined)?.expression);
    if (!opener || !expression.includes('window.open')) return [result({ result: { type: 'undefined' } })];
    return [this.attach(this.newPage(opener.id)), result({ result: { type: 'object' } })];
  }

  private navigate(message: Json, connection: number, result: (value?: Json) => Reply): Reply[] {
    const sessionId = String(message.sessionId);
    const page = this.pageOfSession(sessionId);
    if (!page) return [result()];
    const loaderId = `LOADER-${++this.navigations}`;
    const url = String((message.params as Json | undefined)?.url);
    page.navigation = { connection, sessionId, loaderId, url };
    return [result({ frameId: page.id, loaderId }), ...this.sendNavigation(page)];
  }

  private close(message: Json, targetId: string): Reply[] {
    const page = this.pages.get(targetId);
    if (!page) return [{ id: message.id, result: { success: false } }];
    this.pages.delete(targetId);
    const detached = [...page.sessions].map(([connection, sessionId]) =>
      to(connection, { method: 'Target.detachedFromTarget', params: { sessionId, targetId } }),
    );
    const destroyed: Reply = () => ({ method: 'Target.targetDestroyed', params: { targetId } });
    return [...detached, destroyed, { id: message.id, result: { success: true } }];
  }

  private newPage(openerId?: string): Page {
    const page: Page = { id: `PAGE-${++this.created}`, openerId, sessions: new Map(), waiting: new Set() };
    this.pages.set(page.id, page);
    return page;
  }

  /** Attaches the page, paused, to every auto-attached connection; the event says so to each of them. */
  private attach(page: Page): Reply {
    for (const connection of this.autoAttached) {
      const sessionId = `S-${page.id}-${connection}`;
      page.sessions.set(connection, sessionId);
      page.waiting.add(sessionId);
    }
    const targetInfo = { targetId: page.id, browserContextId: 'CTX-A', type: 'page', openerId: page.openerId };
    return (connection) => {
      const sessionId = page.sessions.get(connection);
      if (!sessionId) return undefined;
      return { method: 'Target.attachedToTarget', params: { sessionId, waitingForDebugger: true, targetInfo } };
    };
  }

  private pageOfSession(sessionId: string): Page | undefined {
    return [...this.pages.values()].find((page) => [...page.sessions.values()].includes(sessionId));
  }

  private letGo(sessionId: string): Reply[] {
    const page = this.pageOfSession(sessionId);
    page?.waiting.delete(sessionId);
    return page ? this.sendNavigation(page) : [];
  }

  private detach(connection: number, sessionId: string): Reply[] {
    const page = this.pageOfSession(sessionId);
    if (!page) return [];
    const event = to(connection, { method: 'Target.detachedFromTarget', params: { sessionId, targetId: page.id } });
    page.waiting.delete(sessionId);
    page.sessions.delete(connection);
    return [event, ...this.sendNavigation(page)];
  }

  /** The events of the page's navigation, once no session holds it; nothing while one does. */
  private sendNavigation(page: Page): Reply[] {
    const navigation = page.navigation;
    if (!navigation || page.waiting.size > 0) return [];
    page.navigation = undefined;
    const { connection, sessionId, loaderId, url } = navigation;
    return [
      to(connection, {
        method: 'Network.requestWillBeSent',
        sessionId,
        params: { requestId: loaderId, loaderId, type: 'Document', request: { url } },
      }),
      to(connection, { method: 'Page.frameNavigated', sessionId, params: { frame: { id: page.id, loaderId, url } } }),
    ];
  }
}
