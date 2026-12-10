import { SERVER_BUSY_MESSAGE } from '../contract/states/server-pause';
import { ok, type Outcome } from './outcome';

const PROBE_TIMEOUT_MS = 1500;

/** A port is free when nothing answers, and ours when its listener answers as swarmloop, a busy server included. */
export async function probePort(name: string, port: number, apiCheck: boolean): Promise<Outcome> {
  try {
    const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal });
    const ours = apiCheck ? answersAsSwarmloop(response.status, await response.text()) : true;
    return ours ? ok(`${name} port ${port} is ours`, String(port)) : taken(name, port);
  } catch (error) {
    return unanswered(name, port, error);
  }
}

/** Swarmloop's own `/health` answer, or the dashboard proxy's 503 for a server too busy to answer. */
function answersAsSwarmloop(status: number, body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { status?: unknown; message?: unknown };
    return (status === 200 && parsed.status === 'ok') || (status === 503 && parsed.message === SERVER_BUSY_MESSAGE);
  } catch {
    return false;
  }
}

function unanswered(name: string, port: number, error: unknown): Outcome {
  const { name: errorName, cause } = error as { name?: string; cause?: { code?: string } };
  const code = cause?.code;
  if (code === 'ECONNREFUSED') {
    return ok(`${name} port ${port} is free`, String(port));
  }
  if (errorName === 'TimeoutError') {
    return {
      status: 'warn',
      line: `${name} port ${port}: the server did not answer within ${PROBE_TIMEOUT_MS / 1000} s`,
      short: String(port),
      action: 'check again in a minute; a busy server answers late',
    };
  }
  const reason = code ?? errorName ?? 'unknown error';
  return {
    status: 'warn',
    line: `${name} port ${port} could not be checked (${reason})`,
    short: String(port),
    action: 'check again in a minute',
  };
}

function taken(name: string, port: number): Outcome {
  return {
    status: 'fail',
    line: `${name} port ${port} is used by another process`,
    short: String(port),
    action: 'stop the other process or change the port',
  };
}
