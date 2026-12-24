import type { RawLogEvent, RawLogPage } from '../../../contract/readable-log/raw-page';
import { appendRead, applyListPart } from '../../../contract/views/live-parts';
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

/** What a call of the watch keeps: the last seq sent, and the last page of the events sent, for a socket that joins. */
interface Sent {
  after: string | null;
  events: RawLogEvent[];
}

/**
 * The watched transcript of one attempt: the attempt's last page first, then the redacted events after the last seq
 * sent, read as the transcript route reads them with `after`. A socket that joins gets the last page it holds.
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
  const seqOf = (item: RawLogEvent): string => String(item.event.seq);
  const kept = (after: string | null, events: RawLogEvent[]): Sent => ({ after, events: events.slice(-PAGE) });
  return {
    first: async (query, login) => {
      const { part, state } = await watched.first(query, login);
      return { part, state: kept(state, applyListPart(null, part, seqOf) ?? []) };
    },
    next: async (query, login, state) => {
      const sent = state as Sent;
      const step = await watched.next(query, login, sent.after);
      return step && { part: step.part, state: kept(step.state, applyListPart(sent.events, step.part, seqOf) ?? []) };
    },
    whole: (state) => ({ items: (state as Sent).events }),
  };
}
