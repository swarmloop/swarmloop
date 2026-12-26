import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CurrentTokenView } from '../../contract/people/people';
import { AppConfig } from '../../config/env/env';
import { AuthService, type Credentials, type Via } from '../sessions/auth.service';
import { setSessionCookie, type CookieResponse } from '../sessions/cookies';
import { SessionService } from '../sessions/session.service';
import { OWN_CREDENTIALS_KEY, PUBLIC_KEY } from './public.decorator';

export interface ActorRequest {
  headers: Credentials;
  actor?: string | null;
  via?: Via | null;
  /** The personal token the request came in by. */
  token?: CurrentTokenView | null;
}

/** Every route needs a session or a personal token, except those marked `@Public()`, and a route marked `@ChecksOwnCredentials()` checks them itself. A request that comes in by its session renews it. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) {
      return true;
    }
    if (this.reflector.get<boolean>(OWN_CREDENTIALS_KEY, context.getHandler())) {
      return true;
    }
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const { allowed, actor, via, session, token } = await this.auth.check(request.headers);
    if (!allowed) {
      throw new UnauthorizedException('log in first');
    }
    request.actor = actor;
    request.via = via;
    request.token = token;
    if (session && (await this.sessions.renew(session))) {
      setSessionCookie(context.switchToHttp().getResponse<CookieResponse>(), this.config, session.id);
    }
    return true;
  }
}
