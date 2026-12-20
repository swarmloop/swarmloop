import type { RawLogEvent, RawLogPage } from '../../../contract/readable-log/raw-page';
import { appendRead } from '../../../contract/views/live-parts';
import type { WatchDefinition } from '../../../live/watch-registry';

/** The events one read gives at most; a longer wait for new events is read in several pages. */
const PAGE = 500;

/** What the transcript watch needs: the transcript route's own read. */
type TranscriptRead = (
  key: string,
  step: string,
  attempt: string,
  query: { after?: string; limit?: string },
) => Promise<RawLogPage>;

/**
 * The watched transcript of one attempt: the attempt's last page first, then the redacted events after the last seq
 * sent, read as the transcript route reads them with `after`.
 */
export function transcriptWatch(read: TranscriptRead): WatchDefinition {
  const own = (query: unknown) => query as { key: string; step: string; attempt: string };
  const watched = appendRead<unknown, RawLogEvent>(
    async (query, _login, after) => {
      const { key, step, attempt } = own(query);
      if (after === null) {
        return (await read(key, step, attempt, { limit: String(PAGE) })).events;
      }
      const events: RawLogEvent[] = [];
      let last = after;
      for (;;) {
        const page = (await read(key, step, attempt, { after: last, limit: String(PAGE) })).events;
        events.push(...page);
        if (page.length < PAGE) {
          return events;
        }
        last = String(page[page.length - 1].event.seq);
      }
    },
    (item) => String(item.event.seq),
  );
  return {
    first: (query, login) => watched.first(query, login),
    next: (query, login, state) => watched.next(query, login, state as string | null),
  };
}
