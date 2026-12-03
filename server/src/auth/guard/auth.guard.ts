import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppConfig } from '../../config/env/env';
import { AuthService, type Credentials, type Via } from '../sessions/auth.service';
import { setSessionCookie, type CookieResponse } from '../sessions/cookies';
import { SessionService } from '../sessions/session.service';
import { PUBLIC_KEY } from './public.decorator';

export interface ActorRequest {
  headers: Credentials;
  actor?: string | null;
  via?: Via | null;
}

/** Every route needs a session or a personal token, except those marked `@Public()`. A request that comes in by its session renews it. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const { allowed, actor, via, session } = await this.auth.check(request.headers);
    if (!allowed) {
      throw new UnauthorizedException('log in first');
    }
    request.actor = actor;
    request.via = via;
    if (session && (await this.sessions.renew(session))) {
      setSessionCookie(context.switchToHttp().getResponse<CookieResponse>(), this.config, session.id);
    }
    return true;
  }
}
