import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import type { CurrentTokenView } from '../../contract/people/people';
import { registerSecretSource } from '../../core/files/secret-sources';
import { isLoopback } from '../guard/bind-check';
import type { SessionEntity } from '../../history/accounts/session.entity';
import { PeopleService } from '../people/people.service';
import { PersonalTokens } from '../tokens/personal-tokens.service';
import type { LoginProvider } from '../../integrations/code-host/login/provider';
import { SessionService, sessionIdOf } from './session.service';

export const OAUTH_PROVIDERS = 'OAUTH_PROVIDERS';

/** How a request proved who it is. */
export type Via = 'session' | 'token';

/** The token of an `Authorization: Bearer` header, or undefined. */
function bearerOf(authorization: string | undefined): string | undefined {
  return /^Bearer (.+)$/i.exec(authorization ?? '')?.[1];
}

interface Resolved {
  actor: string | null;
  via: Via | null;
  session: SessionEntity | null;
  /** The personal token the request came in by, so a route that shows it reads it no more. */
  token: CurrentTokenView | null;
}

export interface Credentials {
  cookie?: string;
  authorization?: string;
}

/** Who is acting: a session or a personal token. Nothing else is let in. */
@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly envToken: string | undefined;
  private unregisterSecrets: (() => void) | undefined;
  private readonly publicUrl: string;

  constructor(
    config: AppConfig,
    private readonly sessions: SessionService,
    private readonly tokens: PersonalTokens,
    private readonly people: PeopleService,
    @Inject(OAUTH_PROVIDERS) private readonly providers: LoginProvider[],
  ) {
    this.publicUrl = config.env.SWARMLOOP_PUBLIC_URL;
    this.envToken = config.env.SWARMLOOP_TOKEN || undefined;
  }

  onModuleInit(): void {
    this.unregisterSecrets = registerSecretSource(() => this.secrets());
  }

  onModuleDestroy(): void {
    this.unregisterSecrets?.();
  }

  /** The `SWARMLOOP_TOKEN` value, when set: it must never reach a log. */
  secrets(): string[] {
    return this.envToken ? [this.envToken] : [];
  }

  /** Every provider, configured or not. */
  all(): LoginProvider[] {
    return this.providers;
  }

  configured(): LoginProvider[] {
    return this.providers.filter((provider) => provider.configured());
  }

  /** The login of a live session, else the person a Bearer personal token acts for, or null. */
  async actorOf(credentials: Credentials): Promise<string | null> {
    return (await this.resolve(credentials)).actor;
  }

  /** The live `session` is set when the request came in by one, so a caller that can answer with a cookie may renew it. */
  async check(credentials: Credentials): Promise<Resolved & { allowed: boolean }> {
    const resolved = await this.resolve(credentials);
    return { allowed: resolved.actor !== null, ...resolved };
  }

  private async resolve(credentials: Credentials): Promise<Resolved> {
    const session = await this.sessions.find(sessionIdOf(credentials.cookie));
    if (session) {
      // A session that outlived an upgrade makes its person known, so the first one becomes the admin.
      await this.people.seen(session.user);
      return { actor: session.user, via: 'session', session, token: null };
    }
    const bearer = bearerOf(credentials.authorization);
    const token = bearer ? await this.tokens.tokenOf(bearer) : null;
    return token
      ? { actor: token.login, via: 'token', session: null, token }
      : { actor: null, via: null, session: null, token: null };
  }

  /** The first-run routes answer while no login exists, and only to this machine. Once a login exists nobody can replace the app. */
  firstRunOpen(request: { host?: string; 'x-forwarded-host'?: string }): boolean {
    return this.configured().length === 0 && this.onThisMachine(request);
  }

  /** True when the request's host and the public URL are both loopback. */
  onThisMachine(request: { host?: string; 'x-forwarded-host'?: string }): boolean {
    return isLoopback(request['x-forwarded-host'] ?? request.host ?? '') && isLoopback(new URL(this.publicUrl).host);
  }
}
