import { SERVER_BUSY_MESSAGE } from '@contract/states/server-pause';
import { reportRead } from './reads-busy';
import { apiBaseUrl } from './runtime-config';

/** The address of an API path: through the dashboard's proxy in the browser, straight to the API on the server. */
export function apiUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') {
    return `${apiBaseUrl()}${suffix}`;
  }
  return `/swarmloop-api${suffix}`;
}

/** What the dashboard's proxy answers with 503 when the connection to the API fails. */
const PROXY_UNREACHABLE_MESSAGE = 'the server is unreachable';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The dashboard's proxy got no answer from the API (too slow, or unreachable): worth retrying. */
    readonly busy = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** A 401 means the session is gone: the browser goes to the login page with the page it left as `next`, unless it is there already. */
function signedOut(response: Response): void {
  if (response.status === 401 && typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }
}

/** Counts a read in flight until it ends: its body is read, or it throws (a 401 redirect and a busy retry end it too). */
async function counted<T>(read: () => Promise<T>): Promise<T> {
  reportRead('api', { delta: 1 });
  try {
    return await read();
  } finally {
    reportRead('api', { delta: -1 });
  }
}

export function api<T>(path: string, init?: RequestInit): Promise<T> {
  return counted(() => request<T>(path, init));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    cache: 'no-store',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.method && init.method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Swarmloop': '1' } : {}),
      ...init?.headers,
    },
  });
  signedOut(response);
  if (!response.ok) {
    const { message, code } = await errorBody(response);
    if (response.status === 503 && message === SERVER_BUSY_MESSAGE) {
      throw new ApiError(503, 'The server is busy, retrying', true);
    }
    if (response.status === 503 && message === PROXY_UNREACHABLE_MESSAGE) {
      throw new ApiError(
        503,
        `The dashboard cannot reach the server (${code ?? 'unknown'}), retrying. If it lasts, run docker compose up -d --force-recreate server dashboard in the swarmloop folder.`,
        true,
      );
    }
    throw new ApiError(response.status, message);
  }
  return response.json() as Promise<T>;
}

/** `size` bytes of a log: the last ones, or the ones that end at the byte offset `before`. */
export interface LogPaging {
  before?: number;
  size?: number;
  /** The index of a check command: the log is that command's output, not the step's. */
  command?: number;
}

async function logResponse(
  runKey: string,
  name: string,
  attempt: string | undefined,
  paging: LogPaging,
): Promise<Response | null> {
  const params = new URLSearchParams();
  if (attempt) {
    params.set('attempt', attempt);
  }
  if (paging.before !== undefined) {
    params.set('before', String(paging.before));
  }
  if (paging.size !== undefined) {
    params.set('size', String(paging.size));
  }
  if (paging.command !== undefined) {
    params.set('command', String(paging.command));
  }
  const query = params.toString() ? `?${params}` : '';
  const path = `/runs/${encodeURIComponent(runKey)}/steps/${encodeURIComponent(name)}/log${query}`;
  const response = await fetch(apiUrl(path), { cache: 'no-store', credentials: 'include' });
  signedOut(response);
  return response.ok ? response : null;
}

/** A part of a log: the bytes asked for, where they start in the file (`X-Log-From`) and where the file ends (`X-Log-Length`). */
export interface LogPage {
  text: string;
  from: number;
  length: number;
}

/** One part of a log, with where it starts and where the whole log ends; null when the answer is not ok. */
export function runLogPage(
  runKey: string,
  name: string,
  attempt?: string,
  paging: LogPaging = {},
): Promise<LogPage | null> {
  return counted(() => readLogPage(runKey, name, attempt, paging));
}

async function readLogPage(
  runKey: string,
  name: string,
  attempt: string | undefined,
  paging: LogPaging,
): Promise<LogPage | null> {
  const response = await logResponse(runKey, name, attempt, paging);
  if (!response) {
    return null;
  }
  const text = await response.text();
  const length = response.headers.get('X-Log-Length');
  const from = response.headers.get('X-Log-From');
  return {
    text,
    from: from === null || !Number.isFinite(Number(from)) ? 0 : Number(from),
    length: length === null || !Number.isFinite(Number(length)) ? text.length : Number(length),
  };
}

async function errorBody(response: Response): Promise<{ message: string; code?: string }> {
  const fallback = `HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { message?: string | string[]; code?: unknown };
    const code = typeof body.code === 'string' ? body.code : undefined;
    if (Array.isArray(body.message)) {
      return { message: body.message.join(', '), code };
    }
    return { message: body.message || fallback, code };
  } catch {
    return { message: fallback };
  }
}
