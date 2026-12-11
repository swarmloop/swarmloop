import type { FlowView } from '../api';
import type { LiveLogPart, LiveSample } from './live';
import {
  applyFlowPart,
  applyLogNote,
  applyLogPart,
  flowPartOf,
  LIVE_CHECK_LINES,
  LIVE_LOG_LINES,
  mergeSamples,
  shownFromTail,
  type ShownLog,
} from './live-parts';

const flow = (fields: Record<string, unknown>) => ({ key: 'run-1', ...fields }) as unknown as FlowView;
const part = (at: number, text: string, extra: Partial<LiveLogPart> = {}): LiveLogPart => ({
  key: 'run-1',
  step: 'implement',
  at,
  text,
  ...extra,
});
const sample = (at: string, source = 'agent', cpu = 1): LiveSample => ({ at, cpu, memory: 1, source });

function applied(parts: LiveLogPart[]): ShownLog {
  let shown: ShownLog | undefined;
  for (const next of parts) {
    const result = applyLogPart(shown, next);
    if (result === 'gap') {
      throw new Error('gap');
    }
    shown = result;
  }
  return shown as ShownLog;
}

describe('flowPartOf and applyFlowPart', () => {
  it('sends the whole view when the room has none', () => {
    const view = flow({ status: 'running' });
    expect(flowPartOf(undefined, view)).toEqual({ key: 'run-1', view });
  });

  it('holds only the changed and the removed keys, and applying it gives the next view', () => {
    const last = flow({ status: 'running', metrics: { tokens: 1 }, phases: [1, 2], gone: true });
    const next = flow({ status: 'running', metrics: { tokens: 2 }, phases: [1, 2], added: 'x' });
    const message = flowPartOf(last, next);
    expect(message).toEqual({ key: 'run-1', changed: { metrics: { tokens: 2 }, added: 'x' }, removed: ['gone'] });
    expect(applyFlowPart(last, message!)).toEqual(next);
  });

  it('sends nothing for a view whose keys all equal the last one', () => {
    expect(flowPartOf(flow({ phases: [1] }), flow({ phases: [1] }))).toBeNull();
  });

  it('treats a key that is undefined as removed', () => {
    const message = flowPartOf(flow({ note: 'a' }), flow({ note: undefined }));
    expect(message).toEqual({ key: 'run-1', changed: {}, removed: ['note'] });
  });

  it('replaces the page with a whole view and ignores a part on no page or another run', () => {
    const whole = { key: 'run-2', view: flow({ key: 'run-2', status: 'done' }) };
    expect(applyFlowPart(flow({ status: 'running' }), whole)).toBe(whole.view);
    const changed = { key: 'run-1', changed: { status: 'done' } as Partial<FlowView>, removed: [] };
    expect(applyFlowPart(null, changed)).toBeNull();
    const other = flow({ key: 'run-2', status: 'running' });
    expect(applyFlowPart(other, changed)).toBe(other);
  });
});

describe('mergeSamples', () => {
  it('keeps one sample per time and source, sorted by time', () => {
    const merged = mergeSamples(
      [sample('2026-01-01T00:00:10Z'), sample('2026-01-01T00:00:00Z')],
      [
        sample('2026-01-01T00:00:10Z', 'agent', 9),
        sample('2026-01-01T00:00:10Z', 'tool'),
        sample('2026-01-01T00:00:05Z'),
      ],
    );
    expect(merged.map((item) => [item.at, item.source, item.cpu])).toEqual([
      ['2026-01-01T00:00:00Z', 'agent', 1],
      ['2026-01-01T00:00:05Z', 'agent', 1],
      ['2026-01-01T00:00:10Z', 'agent', 9],
      ['2026-01-01T00:00:10Z', 'tool', 1],
    ]);
  });
});

describe('applyLogPart', () => {
  it('appends parts in order', () => {
    const shown = applied([part(0, 'one\n'), part(4, 'two\n')]);
    expect(shown).toMatchObject({ text: 'one\ntwo\n', body: 'one\ntwo\n', start: 0, end: 8 });
  });

  it('appends the characters of an overlapping part past the end, and a duplicate once', () => {
    const shown = applied([
      part(0, 'one\n'),
      part(2, 'e\ntwo\n'),
      part(4, 'two\n'),
      part(0, 'one\n'),
      part(4, 'two\n'),
    ]);
    expect(shown.text).toBe('one\ntwo\n');
    expect(applied([part(0, 'one\n'), part(4, 'two\n'), part(4, 'two\n')]).text).toBe('one\ntwo\n');
  });

  it('answers gap when there is no log or the part starts past its end', () => {
    expect(applyLogPart(undefined, part(4, 'two\n'))).toBe('gap');
    const shown = applied([part(0, 'one\n')]);
    expect(applyLogPart(shown, part(9, 'x\n'))).toBe('gap');
  });

  it('starts over at 0 with its own samples', () => {
    const first = applied([part(0, 'old\n', { samples: [sample('2026-01-01T00:00:00Z')] })]);
    const again = applyLogPart(first, part(0, 'new\n', { samples: [sample('2026-01-01T00:01:00Z')] })) as ShownLog;
    expect(again.text).toBe('new\n');
    expect(again.samples.map((item) => item.at)).toEqual(['2026-01-01T00:01:00Z']);
  });

  it('merges the samples of later parts and keeps the usage of the last part that has one', () => {
    const usage = { tokensIn: 1, tokensOut: 2, usd: 3 };
    const shown = applied([
      part(0, 'a\n', { samples: [sample('2026-01-01T00:00:00Z')], usage }),
      part(2, 'b\n', { samples: [sample('2026-01-01T00:00:05Z')] }),
    ]);
    expect(shown.samples).toHaveLength(2);
    expect(shown.usage).toEqual(usage);
  });

  it('keeps the last lines of a log, says how much is left out, and moves start', () => {
    const lines = Array.from({ length: LIVE_LOG_LINES + 5 }, (_, index) => `line ${index}\n`);
    const shown = applied([
      part(0, lines.slice(0, 3).join('')),
      part(lines.slice(0, 3).join('').length, lines.slice(3).join('')),
    ]);
    expect(shown.text).toBe(lines.slice(5).join(''));
    expect(shown.start).toBe(lines.slice(0, 5).join('').length);
    expect(shown.body.split('\n')[0]).toMatch(/earlier output is not shown; History has the whole log/);
    expect(shown.body.endsWith(shown.text)).toBe(true);
  });

  it('keeps fewer lines of a check command', () => {
    const lines = Array.from({ length: LIVE_CHECK_LINES + 1 }, (_, index) => `line ${index}\n`);
    const shown = applied([part(0, lines.join(''), { command: 2 })]);
    expect(shown.command).toBe(2);
    expect(shown.text).toBe(lines.slice(1).join(''));
  });

  it('shows waiting for output when the text is empty', () => {
    expect(applied([part(0, '')]).body).toBe('waiting for output\n');
  });

  it('clears a note', () => {
    const noted = applyLogNote(applied([part(0, 'one\n')]), { key: 'run-1', step: 'implement', body: 'paused\n' });
    expect(noted).toMatchObject({ body: 'paused\n', note: true, text: 'one\n' });
    const next = applyLogPart(noted, part(4, 'two\n')) as ShownLog;
    expect(next.body).toBe('one\ntwo\n');
    expect(next.note).toBeUndefined();
  });

  it('shows a note on a step that has no log yet', () => {
    const noted = applyLogNote(undefined, { key: 'run-1', step: 'checks', command: 1, body: 'waiting\n' });
    expect(noted).toMatchObject({ command: 1, body: 'waiting\n', end: 0 });
  });
});

describe('shownFromTail', () => {
  it('followed by later parts equals the window of the parts applied from offset 0', () => {
    const lines = Array.from({ length: LIVE_LOG_LINES + 1000 }, (_, index) => `line ${index}\n`);
    const text = lines.join('');
    const cutAt = lines.slice(0, 1500).join('').length;
    const readAt = lines.slice(0, 2600).join('').length;
    const watched = applied([
      part(0, text.slice(0, cutAt)),
      part(cutAt, text.slice(cutAt, readAt)),
      part(readAt, text.slice(readAt)),
    ]);
    const tail = lines.slice(600, 2600).join('');
    const joined = shownFromTail('run-1', 'implement', undefined, tail, readAt);
    const caught = applyLogPart(joined, part(readAt, text.slice(readAt))) as ShownLog;
    expect(caught.end).toBe(watched.end);
    expect(caught.text).toBe(watched.text);
    expect(caught.body).toBe(watched.body);
  });

  it('puts the end of the log where the read says, also when the tail is shorter than the file', () => {
    const shown = shownFromTail('run-1', 'implement', undefined, 'tail\n', 1000);
    expect(shown).toMatchObject({ start: 995, end: 1000, text: 'tail\n' });
    expect(applyLogPart(shown, part(1000, 'more\n'))).toMatchObject({ text: 'tail\nmore\n', end: 1005 });
  });
});
