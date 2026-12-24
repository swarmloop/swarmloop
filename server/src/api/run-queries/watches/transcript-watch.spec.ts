import type { RawLogEvent, RawLogPage } from '../../../contract/readable-log/raw-page';
import type { StepEvent } from '../../../contract/steps/step-events';
import { LiveWatches } from '../../../live/watch-registry';
import { transcriptWatch } from './transcript-watch';

const event = (seq: number): RawLogEvent => ({ event: { seq } as StepEvent, output: null });

const query = { key: 'run-1', step: 'implement', attempt: 'attempt-1' };

function setup(stored: RawLogEvent[]) {
  const asked: Array<{ after?: string; limit?: string }> = [];
  const held = { events: stored };
  const read = (_key: string, _step: string, _attempt: string, ask: { after?: string; limit?: string }) => {
    asked.push(ask);
    const after = ask.after === undefined ? -1 : Number(ask.after);
    const events = held.events.filter((one) => one.event.seq > after);
    return Promise.resolve({
      events: ask.after === undefined ? events.slice(-500) : events,
      before: null,
    } as RawLogPage);
  };
  const watches = new LiveWatches();
  watches.define('transcript', transcriptWatch(read));
  const sent: Array<{ part: unknown }> = [];
  watches.connect({ id: 'a', login: null, emit: (_name, payload) => void sent.push(payload as { part: unknown }) });
  return { watches, sent, held, asked };
}

describe('the transcript watch', () => {
  it('reads only the events after the last one it sent, and sends them as appended', async () => {
    const { watches, sent, held, asked } = setup([event(1), event(2)]);
    await watches.watch('a', 'transcript', query);
    held.events = [event(1), event(2), event(3)];
    await watches.refresh('transcript');
    expect(asked).toEqual([{ limit: '500' }, { after: '2', limit: '500' }]);
    expect(sent.map((entry) => entry.part)).toEqual([{ items: [event(1), event(2)] }, { appended: [event(3)] }]);
  });

  it('gives a socket that joins the events sent so far, cut to the last page, and reads nothing for it', async () => {
    const stored = Array.from({ length: 600 }, (_, n) => event(n + 1));
    const { watches, held, asked } = setup(stored.slice(0, 550));
    await watches.watch('a', 'transcript', query);
    held.events = stored;
    await watches.refresh('transcript');
    asked.length = 0;
    const joined: Array<{ part: unknown }> = [];
    watches.connect({
      id: 'late',
      login: null,
      emit: (_name, payload) => void joined.push(payload as { part: unknown }),
    });
    await watches.watch('late', 'transcript', query);
    expect(asked).toEqual([]);
    expect(joined).toEqual([{ ...query, part: { items: stored.slice(-500) } }]);
  });

  it('asks only after the last seq for the next read of a joined read', async () => {
    const { watches, held, asked } = setup([event(1)]);
    await watches.watch('a', 'transcript', query);
    watches.connect({ id: 'late', login: null, emit: () => undefined });
    await watches.watch('late', 'transcript', query);
    held.events = [event(1), event(2)];
    asked.length = 0;
    await watches.refresh('transcript');
    expect(asked).toEqual([{ after: '1', limit: '500' }]);
  });
});
