import { logMessages, type LogMessage } from '../contract/readable-log/readable-log';
import type { TestApp } from './test-app';

/** The messages the raw log view shows for a step of a run: what `GET /runs/:key/steps/:step/log` serves, read as the dashboard reads it. */
export async function rawViewOf(app: TestApp, key: string, step: string): Promise<LogMessage[]> {
  const response = await fetch(`${app.url}/runs/${key}/steps/${step}/log`, { headers: app.auth });
  return logMessages(await response.text());
}
