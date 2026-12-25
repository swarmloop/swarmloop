import type { AppConfig } from '../../config/env/env';
import type { LoginStates } from './login-states';
import type { ProviderName } from '../../integrations/code-host/login/provider';
import { SESSION_COOKIE, SESSION_DAYS } from './session.service';

export const STATE_COOKIE = 'swarmloop_state';
export const REPORT_COOKIE = 'swarmloop_report';
/** How long a report pass lasts after its last grant. */
export const REPORT_PASS_HOURS = 12;

export interface CookieResponse {
  cookie(name: string, value: string, options: Record<string, unknown>): void;
  clearCookie(name: string, options: Record<string, unknown>): void;
  redirect(url: string): void;
}

export function cookieOptions(config: AppConfig): Record<string, unknown> {
  return { httpOnly: true, sameSite: 'lax', secure: config.env.SWARMLOOP_PUBLIC_URL.startsWith('https:') };
}

/** Sets the session cookie for the full 14 days, at sign-in and each time the session's expiry moves. */
export function setSessionCookie(response: CookieResponse, config: AppConfig, id: string): void {
  response.cookie(SESSION_COOKIE, id, { ...cookieOptions(config), path: '/', maxAge: SESSION_DAYS * 24 * 3600 * 1000 });
}

/**
 * Sets the pass that lets a report's own files in. A report's frame has an origin of its own, so the browser sends no session
 * cookie for them; this cookie is sent in its place, so it must be allowed across sites, and a browser takes that only on https or localhost.
 */
export function setReportPassCookie(response: CookieResponse, id: string): void {
  response.cookie(REPORT_COOKIE, id, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
    maxAge: REPORT_PASS_HOURS * 3600 * 1000,
  });
}

/** Starts a login or an app: the state goes to the browser in a cookie and stays on the server for ten minutes. */
export function startState(
  states: LoginStates,
  config: AppConfig,
  provider: ProviderName,
  response: CookieResponse,
  pkce = true,
  replaceBy?: string,
  next?: string,
): { state: string; verifier: string } {
  const started = states.start(provider, pkce, replaceBy, next);
  response.cookie(STATE_COOKIE, started.state, { ...cookieOptions(config), path: '/auth', maxAge: 10 * 60 * 1000 });
  return started;
}
