import { eventMessages } from '../contract/readable-log/event-messages';
import type { RawLogPage } from '../contract/readable-log/raw-page';
import type { LogMessage } from '../contract/readable-log/readable-log';
import type { TestApp } from './test-app';

/** The messages the raw log view shows for a step of a run: the pages `GET /runs/:key/steps/:step/transcript` serves, read back to the first event as the dashboard reads them. */
export async function rawViewOf(app: TestApp, key: string, step: string): Promise<LogMessage[]> {
  const entries: RawLogPage['events'] = [];
  let before: number | null | undefined;
  while (before !== null) {
    const query = before === undefined ? '' : `?before=${before}`;
    const response = await fetch(`${app.url}/runs/${key}/steps/${step}/transcript${query}`, { headers: app.auth });
    const page = (await response.json()) as RawLogPage;
    entries.unshift(...page.events);
    before = page.before;
  }
  return eventMessages(entries);
}
