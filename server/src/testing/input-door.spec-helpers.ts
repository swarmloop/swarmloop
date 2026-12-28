import { connect } from 'net';
import type { AddTaskBody, ChangeTaskBody } from '../contract/commands/backlog-actions';

/** A request as the dashboard builds it: a path with its query, and the fetch options. */
export interface DashboardRequest {
  path: string;
  init?: RequestInit;
}

const encode = encodeURIComponent;

/**
 * A POST with a JSON content type and no content-length or transfer-encoding, as `curl -X POST` sends it.
 * Its `req.body` is undefined, which fetch never produces: it always sends a content-length.
 */
export function postWithoutBody(
  url: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; message: string }> {
  const { hostname, port } = new URL(url);
  const lines = [`POST ${path} HTTP/1.1`, `host: ${hostname}`, 'content-type: application/json', 'connection: close'];
  lines.push(...Object.entries(headers).map(([name, value]) => `${name}: ${value}`), '', '');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect({ host: hostname, port: Number(port) }, () => socket.write(lines.join('\r\n')));
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      const [head, body = ''] = Buffer.concat(chunks).toString().split('\r\n\r\n');
      resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1]), message: body });
    });
  });
}

/** `listRuns` in dashboard/lib/endpoints/endpoints.ts: a filter is sent only when it is set. */
export function runsListRequest(query: {
  part: string;
  q: string;
  cursor?: string;
  backlog?: string;
  outcome?: string;
  ended?: { from?: string; to?: string };
}): DashboardRequest {
  const params = new URLSearchParams({ part: query.part });
  if (query.q !== '') params.set('q', query.q);
  if (query.cursor !== undefined) params.set('cursor', query.cursor);
  if (query.backlog !== undefined) params.set('backlog', query.backlog);
  if (query.outcome !== undefined) params.set('outcome', query.outcome);
  if (query.ended !== undefined) params.set('ended', `${query.ended.from ?? ''}..${query.ended.to ?? ''}`);
  return { path: `/runs?${params}` };
}

/** `getStepEvents`: the step is left out for the events of every step. */
export function runEventsRequest(key: string, name: string | null, after: number): DashboardRequest {
  const step = name === null ? '' : `step=${encode(name)}&`;
  return { path: `/runs/${encode(key)}/events?${step}after=${after}&limit=500` };
}

/** `logResponse` in dashboard/lib/api.ts. */
export function stepLogRequest(
  key: string,
  name: string,
  attempt: string | undefined,
  paging: { before?: number; size?: number; command?: number },
): DashboardRequest {
  const params = new URLSearchParams();
  if (attempt) params.set('attempt', attempt);
  if (paging.before !== undefined) params.set('before', String(paging.before));
  if (paging.size !== undefined) params.set('size', String(paging.size));
  if (paging.command !== undefined) params.set('command', String(paging.command));
  const query = params.toString() ? `?${params}` : '';
  return { path: `/runs/${encode(key)}/steps/${encode(name)}/log${query}` };
}

/** `getRunTranscript`: the fields that are given, in the order they are written. */
export function transcriptRequest(
  key: string,
  name: string,
  paging: { attempt?: string; before?: number; after?: number; limit?: number },
): DashboardRequest {
  const query = Object.entries(paging)
    .filter(([, value]) => value !== undefined)
    .map(([field, value]) => `${field}=${encode(String(value))}`)
    .join('&');
  return { path: `/runs/${encode(key)}/steps/${encode(name)}/transcript${query ? `?${query}` : ''}` };
}

export const overviewRequest = (tz: number): DashboardRequest => ({
  path: `/overview?tz=${tz}`,
});

export const statsRequest = (range: string, tz: number): DashboardRequest => ({
  path: `/stats?range=${range}&tz=${tz}`,
});

export const statsRunsRequest = (range: string, tz: number): DashboardRequest => ({
  path: `/stats/runs?range=${range}&tz=${tz}`,
});

/** `stopRun`, `resumeRun` and `rebaseRun`: a POST with no body. */
export const runCommandRequest = (key: string, command: 'stop' | 'resume' | 'rebase'): DashboardRequest => ({
  path: `/runs/${encode(key)}/${command}`,
  init: { method: 'POST' },
});

/** Every field of the contract's `AddTaskBody`. */
export const FULL_TASK: AddTaskBody = {
  id: 'full',
  title: 'A task',
  description: 'Does a thing.',
  repositories: ['demo'],
  covers: [],
  depends: [],
  files: ['src/a.ts'],
  proof: ['a.spec.ts'],
  manual: false,
  fixesMain: null,
  tunesChecks: null,
  milestone: null,
  attachments: [],
};

/** Every field of the contract's `ChangeTaskBody`. */
export const FULL_CHANGE: ChangeTaskBody = {
  title: 'Changed',
  description: 'Does another thing.',
  repositories: ['demo'],
  covers: [],
  depends: [],
  files: ['src/b.ts'],
  proof: ['b.spec.ts'],
  attachments: [],
  milestone: null,
  position: 0,
  expectedRevision: 0,
};
