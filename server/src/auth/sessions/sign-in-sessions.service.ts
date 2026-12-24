import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { Clock } from '../../core/clock';
import { redact } from '../../config/env/redact';
import { rememberSecret } from '../../core/files/secret-sources';
import type { SignInView } from '../../contract/people/connections';
import { viewPartOf } from '../../contract/views/live-parts';
import type { Connection, SignInFlow } from '../../integrations/connection';
import { LiveWatches } from '../../live/watch-registry';
import { CliSignIn, type CliSignInRun } from '../../sandbox/images/cli-sign-in';
import { ConnectionCatalog, CONNECTIONS, requirePerson } from '../connections/connection-catalog';

/** A session that ended stays for a short time, so the page can read how it ended. */
const RETAIN_MS = 5 * 60 * 1000;
const MESSAGE_LINES = 5;

interface Session {
  id: string;
  login: string;
  connection: Connection;
  flow: SignInFlow;
  run: CliSignInRun;
  deadline: number;
  /** Ends the session at its deadline even when nobody asks about it. Cleared when the session ends. */
  timer?: ReturnType<typeof setTimeout>;
  phase: 'running' | 'done' | 'failed';
  message: string | null;
  endedAt: number | null;
  codeSent: boolean;
}

/**
 * The CLI sign-ins that are under way, in memory. Each belongs to the person who started it and ends by itself:
 * with the CLI's exit, or at its deadline. A credential is stored only through the catalog, after its test passes.
 */
@Injectable()
export class SignInSessions implements OnModuleDestroy {
  private readonly sessions = new Map<string, Session>();

  constructor(
    @Inject(CONNECTIONS) private readonly connections: readonly Connection[],
    private readonly cli: CliSignIn,
    private readonly catalog: ConnectionCatalog,
    private readonly clock: Clock,
    @Optional() private readonly watches?: LiveWatches,
  ) {
    this.watches?.define('signIn', {
      first: (query, login) => {
        const session = this.watched(query, login);
        const view = session && this.view(session);
        return Promise.resolve(view ? { part: { view }, state: view } : null);
      },
      next: (query, login, state) => {
        const session = this.watched(query, login);
        const view = session && this.view(session);
        const part = view && viewPartOf(state as SignInView, view);
        return Promise.resolve(view && part ? { part, state: view } : null);
      },
      perLogin: true,
    });
  }

  async start(id: string, actor: string | null): Promise<SignInView> {
    const login = requirePerson(actor);
    this.sweep();
    const connection = this.connections.find((one) => one.id === id);
    if (!connection) {
      throw new NotFoundException(`${id} is not a connection`);
    }
    const flow = connection.signIn?.();
    if (!flow) {
      throw new BadRequestException(`${connection.label} has no sign-in`);
    }
    await this.replaceOlder(login, id);
    const key = randomUUID();
    const run = await this.cli.run({ runtime: id, command: flow.command(), hosts: flow.hosts, key }).catch((error) => {
      throw new BadRequestException(this.masked(error instanceof Error ? error.message : String(error)));
    });
    const session: Session = {
      id: key,
      login,
      connection,
      flow,
      run,
      deadline: this.clock.now() + flow.timeoutMs,
      phase: 'running',
      message: null,
      endedAt: null,
      codeSent: false,
    };
    session.timer = setTimeout(() => this.end(session, 'failed', 'the sign-in timed out'), flow.timeoutMs);
    this.sessions.set(key, session);
    void run.exited.then((code) => this.finish(session, code));
    this.changed(session);
    return this.view(session);
  }

  poll(id: string, sessionId: string, actor: string | null): SignInView {
    return this.view(this.own(id, sessionId, actor));
  }

  /** Hands the code the person typed to the CLI that asked for it. */
  submit(id: string, sessionId: string, actor: string | null, code: string): SignInView {
    const session = this.own(id, sessionId, actor);
    if (session.phase !== 'running') {
      throw new BadRequestException('the sign-in has ended');
    }
    if (code.trim() === '') {
      throw new BadRequestException('type the code the page shows');
    }
    rememberSecret(code);
    session.codeSent = true;
    session.run.write(`${code}\n`);
    this.changed(session);
    return this.view(session);
  }

  async onModuleDestroy(): Promise<void> {
    for (const session of this.sessions.values()) {
      this.end(session, 'failed', 'the server stopped');
    }
    await Promise.all([...this.sessions.values()].map((session) => session.run.stop()));
    this.sessions.clear();
  }

  private own(id: string, sessionId: string, actor: string | null): Session {
    const login = requirePerson(actor);
    this.sweep();
    const session = this.sessions.get(sessionId);
    if (!session || session.connection.id !== id) {
      throw new NotFoundException('there is no such sign-in');
    }
    if (session.login !== login) {
      throw new ForbiddenException('this sign-in belongs to someone else');
    }
    return session;
  }

  /** The session of a watch: only for the login that owns it, and none for any other. */
  private watched(query: unknown, login: string | null): Session | null {
    const { id, session: sessionId } = query as { id: string; session: string };
    const session = this.sessions.get(sessionId);
    return session && session.connection.id === id && session.login === login ? session : null;
  }

  /** Tells the page that watches the session what changed. */
  private changed(session: Session): void {
    void this.watches?.refresh('signIn', (query) => (query as { session: string }).session === session.id);
  }

  /** Ends the sessions past their deadline and drops the ones that ended a while ago. */
  private sweep(): void {
    const now = this.clock.now();
    for (const session of this.sessions.values()) {
      if (session.phase === 'running' && now >= session.deadline) {
        this.end(session, 'failed', 'the sign-in timed out');
      } else if (session.endedAt !== null && now - session.endedAt >= RETAIN_MS) {
        this.sessions.delete(session.id);
      }
    }
  }

  private async replaceOlder(login: string, id: string): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.login === login && session.connection.id === id) {
        this.sessions.delete(session.id);
        this.end(session, 'failed', 'a newer sign-in replaced this one');
        await session.run.stop();
      }
    }
  }

  private async finish(session: Session, code: number | null): Promise<void> {
    if (session.phase !== 'running') {
      return;
    }
    // The CLI has ended: the deadline must not cut in while its credential is tested and stored.
    clearTimeout(session.timer);
    const { fields } = session.flow.parse(session.run.output());
    if (fields) {
      session.connection.secrets(fields).forEach(rememberSecret);
    }
    if (code !== 0 || !fields) {
      this.end(session, 'failed', this.lastLines(session.run.output()));
      return;
    }
    try {
      await this.catalog.save(session.connection.id, session.login, fields);
      this.end(session, 'done', null);
    } catch (error) {
      this.end(session, 'failed', this.masked(error instanceof Error ? error.message : String(error)));
    }
  }

  private end(session: Session, state: 'done' | 'failed', message: string | null): void {
    if (session.phase !== 'running') {
      return;
    }
    clearTimeout(session.timer);
    session.phase = state;
    session.message = message;
    session.endedAt = this.clock.now();
    void session.run.stop();
    this.changed(session);
  }

  private lastLines(output: string): string {
    const lines = output
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-MESSAGE_LINES);
    return this.masked(lines.join('\n') || 'the sign-in ended without a credential');
  }

  private masked(text: string): string {
    return redact(text);
  }

  private view(session: Session): SignInView {
    const shown = session.flow.parse(session.run.output());
    const state =
      session.phase === 'running' ? (shown.asksForCode && !session.codeSent ? 'code' : 'waiting') : session.phase;
    return { id: session.id, state, link: shown.link, code: shown.code, message: session.message };
  }
}
