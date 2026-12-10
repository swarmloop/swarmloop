import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SERVER_BUSY_MESSAGE } from '@contract/states/server-pause';
import { apiBaseUrl, publicUrl } from './lib/runtime-config';

const PREFIX = '/swarmloop-api';
/** The OAuth callback is `SWARMLOOP_PUBLIC_URL/auth/<provider>/callback`, the dashboard origin, so the API serves it here. */
const AUTH_PREFIX = '/auth/';
/** Plain segments only: no empty one (`/auth//evil`) and no backslash. */
const AUTH_PATH = /^\/auth(\/[^/\\]+)+$/;
/** How long the API may take to start answering before the dashboard says the server is busy. */
const PROXY_WAIT_MS = 10_000;
const OWN_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'dashboard'];

/** DNS rebinding guard: only loopback, the public URL host and the compose name may reach the dashboard. */
function hostAllowed(host: string): boolean {
  const value = host.trim().toLowerCase();
  const name = value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : value.split(':')[0];
  return [...OWN_HOSTS, new URL(publicUrl()).hostname.toLowerCase()].includes(name);
}

/** `//host` and `/\host` would make the URL parser switch to another host. */
function pathRefused(path: string): boolean {
  return !/^\/(?![/\\])/.test(path) || path.includes('\\');
}

/** The API URL with the caller's path and query set on it. Only those two parts come from the caller, never the host. */
function apiUrl(path: string, search: string): URL {
  const target = new URL(apiBaseUrl());
  target.pathname = path;
  target.search = search;
  return target;
}

/** The system error code `fetch` puts in `error.cause.code` (`ECONNREFUSED`, `ENOTFOUND`...), or `unknown` when there is none. */
function failureCode(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === 'string' ? code : 'unknown';
}

/** The API call goes on with its method, headers and body. A wait for headers longer than `PROXY_WAIT_MS` means the server is busy; any other fetch failure means it is unreachable, with the system error code. */
async function forward(request: NextRequest, path: string, search: string): Promise<NextResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_WAIT_MS);
  try {
    const headers = new Headers(request.headers);
    headers.delete('host');
    // The API tells a call from the person's own machine by the host the browser used, as the rewrite sent it.
    headers.set('x-forwarded-host', request.headers.get('host') ?? request.nextUrl.host);
    headers.set('x-forwarded-proto', request.nextUrl.protocol.replace(':', ''));
    const upstream = await fetch(apiUrl(path, search), {
      method: request.method,
      headers,
      body: request.body,
      duplex: 'half',
      redirect: 'manual',
      signal: controller.signal,
    } as RequestInit);
    // `fetch` already decoded the body, so its encoding and length no longer describe it.
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    return new NextResponse(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    if (controller.signal.aborted) {
      return NextResponse.json({ message: SERVER_BUSY_MESSAGE }, { status: 503 });
    }
    return NextResponse.json({ message: 'the server is unreachable', code: failureCode(error) }, { status: 503 });
  } finally {
    clearTimeout(timer);
  }
}

/** Answers only to its own hosts, and proxies the browser's API calls to the URL the container started with, and only to that host. */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  if (!hostAllowed(request.headers.get('host') ?? request.nextUrl.host)) {
    return new NextResponse(null, { status: 421 });
  }
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith(AUTH_PREFIX)) {
    if (!AUTH_PATH.test(pathname) || pathRefused(pathname)) {
      return new NextResponse(null, { status: 400 });
    }
    return NextResponse.rewrite(new URL(`${pathname}${search}`, apiBaseUrl()));
  }
  if (!pathname.startsWith(PREFIX)) {
    return NextResponse.next();
  }
  const path = pathname.slice(PREFIX.length);
  return pathRefused(path) ? new NextResponse(null, { status: 400 }) : forward(request, path, search);
}

export const config = { matcher: ['/:path*'] };
