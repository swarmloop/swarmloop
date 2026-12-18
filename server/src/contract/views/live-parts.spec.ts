import type { FlowView } from '../api';
import type { LiveLogPart, LiveSample } from './live';
import {
  applyFlowPart,
  applyListPart,
  applyViewPart,
  appendPartOf,
  appendRead,
  applyLogNote,
  applyLogPart,
  flowPartOf,
  listPartOf,
  LIVE_CHECK_BYTES,
  LIVE_LOG_BYTES,
  mergeSamples,
  shownFromTail,
  viewPartOf,
  viewRead,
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
const kilobyteLines = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${index}`.padEnd(1023, 'x') + '\n');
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

describe('viewPartOf and applyViewPart', () => {
  type Figures = { total: number; names: string[]; note?: string };

  it('gives the whole view when none was sent', () => {
    const next: Figures = { total: 1, names: [] };
    expect(viewPartOf<Figures>(null, next)).toEqual({ view: next });
  });

  it('gives only the changed and the removed keys, and applying it gives the next view', () => {
    const last: Figures = { total: 1, names: ['a'], note: 'x' };
    const next: Figures = { total: 2, names: ['a'] };
    const part = viewPartOf(last, next);
    expect(part).toEqual({ changed: { total: 2 }, removed: ['note'] });
    expect(applyViewPart(last, part!)).toEqual(next);
  });

  it('gives null when nothing differs', () => {
    expect(viewPartOf<Figures>({ total: 1, names: ['a'] }, { total: 1, names: ['a'] })).toBeNull();
  });

  it('gives nothing held for a part of changes when nothing is held', () => {
    expect(applyViewPart<Figures>(null, { changed: { total: 2 }, removed: [] })).toBeNull();
    expect(applyViewPart<Figures>(null, { view: { total: 2, names: [] } })).toEqual({ total: 2, names: [] });
  });
});

describe('listPartOf and applyListPart', () => {
  type Line = { key: string; title: string };
  const keyOf = (line: Line): string => line.key;
  const lines = (...entries: Array<[string, string]>): Line[] => entries.map(([key, title]) => ({ key, title }));

  it('gives the whole list when none was sent', () => {
    const next = lines(['a', 'A']);
    expect(listPartOf(null, next, keyOf)).toEqual({ items: next });
  });

  it('gives only the new or different items, the gone keys and the order, and applying it gives the next list', () => {
    const last = lines(['a', 'A'], ['b', 'B'], ['c', 'C']);
    const next = lines(['d', 'D'], ['a', 'A'], ['c', 'C2']);
    const part = listPartOf(last, next, keyOf);
    expect(part).toEqual({ changed: lines(['d', 'D'], ['c', 'C2']), removed: ['b'], order: ['d', 'a', 'c'] });
    expect(applyListPart(last, part!, keyOf)).toEqual(next);
  });

  it('gives a part with no items for an order change alone', () => {
    const last = lines(['a', 'A'], ['b', 'B']);
    const next = lines(['b', 'B'], ['a', 'A']);
    const part = listPartOf(last, next, keyOf);
    expect(part).toEqual({ changed: [], removed: [], order: ['b', 'a'] });
    expect(applyListPart(last, part!, keyOf)).toEqual(next);
  });

  it('gives null when the list is the same', () => {
    expect(listPartOf(lines(['a', 'A']), lines(['a', 'A']), keyOf)).toBeNull();
  });

  it('gives nothing held for a part of changes when nothing is held', () => {
    expect(applyListPart(null, { changed: [], removed: [], order: [] }, keyOf)).toBeNull();
    expect(applyListPart(null, { items: lines(['a', 'A']) }, keyOf)).toEqual(lines(['a', 'A']));
  });
});

describe('appended parts', () => {
  type Line = { key: string; title: string };
  const keyOf = (line: Line): string => line.key;
  const line = (key: string): Line => ({ key, title: key.toUpperCase() });

  it('appends the items whose key is not held, in order, and skips the held ones', () => {
    const next = applyListPart([line('a'), line('b')], { appended: [line('b'), line('c'), line('d')] }, keyOf);
    expect(next?.map(keyOf)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('gives nothing held for an appended part when nothing is held', () => {
    expect(applyListPart(null, { appended: [line('a')] }, keyOf)).toBeNull();
  });

  it('makes a part of the items and null for none', () => {
    expect(appendPartOf([line('a')])).toEqual({ appended: [line('a')] });
    expect(appendPartOf([])).toBeNull();
  });
});

describe('viewRead', () => {
  it('gives the whole view first and then only the changed keys, or null when none changed', async () => {
    let answer = { a: 1, b: 2 };
    const read = viewRead<string, { a: number; b: number }>(() => Promise.resolve(answer));
    const first = await read.first('q', null);
    expect(first.part).toEqual({ view: { a: 1, b: 2 } });
    expect(await read.next('q', null, first.state)).toBeNull();
    answer = { a: 1, b: 3 };
    const next = await read.next('q', null, first.state);
    expect(next?.part).toEqual({ changed: { b: 3 }, removed: [] });
    expect(next?.state).toEqual({ a: 1, b: 3 });
  });
});

describe('appendRead', () => {
  it('reads the whole list first, then after the last key, and keeps the state when nothing is new', async () => {
    const held = ['a', 'b'];
    const afters: Array<string | null> = [];
    const read = appendRead<string, string>(
      (_query, _login, after) => {
        afters.push(after);
        return Promise.resolve(after === null ? [...held] : held.slice(held.indexOf(after) + 1));
      },
      (item) => item,
    );
    const first = await read.first('q', null);
    expect(first).toEqual({ part: { items: ['a', 'b'] }, state: 'b' });
    expect(await read.next('q', null, first.state)).toBeNull();
    held.push('c', 'd');
    expect(await read.next('q', null, first.state)).toEqual({ part: { appended: ['c', 'd'] }, state: 'd' });
    expect(afters).toEqual([null, 'b', 'b']);
  });
});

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

  it('keeps the last bytes of a log at a line start, says how many are left out, and moves start', () => {
    const lines = kilobyteLines(LIVE_LOG_BYTES / 1024 + 5);
    const first = lines.slice(0, 3).join('');
    const shown = applied([part(0, first), part(first.length, lines.slice(3).join(''))]);
    expect(shown.text).toBe(lines.slice(5).join(''));
    expect(shown.start).toBe(5 * 1024);
    expect(shown.body.split('\n')[0]).toBe('… 5120 bytes of earlier output are not shown; History has the whole log');
    expect(shown.body.endsWith(shown.text)).toBe(true);
  });

  it('moves a window that starts inside a line forward to the next line', () => {
    const lines = Array.from({ length: 17 }, (_, index) => `${index}`.padEnd(999, 'x') + '\n');
    const shown = applied([part(0, lines.join(''), { command: 2 })]);
    expect(shown.text).toBe(lines.slice(1).join(''));
    expect(shown.start).toBe(1000);
  });

  it('keeps fewer bytes of a check command', () => {
    const lines = kilobyteLines(LIVE_CHECK_BYTES / 1024 + 1);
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

  it('adds the samples and usage of a note with no body and leaves the text alone', () => {
    const shown = applied([part(0, 'one\n', { samples: [sample('t1')] })]);
    const pushed = applyLogNote(shown, {
      key: 'run-1',
      step: 'implement',
      samples: [sample('t2')],
      usage: { tokensIn: 5, tokensOut: 1, usd: 0.1 },
    });
    expect(pushed).toMatchObject({ text: 'one\n', body: 'one\n', note: false, usage: { tokensIn: 5 } });
    expect(pushed.samples.map((item) => item.at)).toEqual(['t1', 't2']);
  });

  it('shows no text for an agent step that only has pushes, and returns a shown note to its text', () => {
    const first = applyLogNote(undefined, { key: 'run-1', step: 'implement', samples: [sample('t1')] });
    expect(first).toMatchObject({ text: '', body: '', end: 0 });
    const again = applyLogNote(first, {
      key: 'run-1',
      step: 'implement',
      usage: { tokensIn: 1, tokensOut: 1, usd: 0 },
    });
    expect(again).toMatchObject({ body: '', usage: { tokensIn: 1 } });
    expect(again.samples.map((item) => item.at)).toEqual(['t1']);
    const noted = applyLogNote(applied([part(0, 'one\n')]), { key: 'run-1', step: 'implement', body: 'paused\n' });
    expect(applyLogNote(noted, { key: 'run-1', step: 'implement' })).toMatchObject({ body: 'one\n', note: false });
  });

  it('starts the samples over when a note says its attempt begins', () => {
    const shown = applied([part(0, 'one\n', { samples: [sample('t1')] })]);
    const begun = applyLogNote(shown, { key: 'run-1', step: 'implement', restart: true, samples: [sample('t2')] });
    expect(begun.samples.map((item) => item.at)).toEqual(['t2']);
  });

  it('shows a note on a step that has no log yet', () => {
    const noted = applyLogNote(undefined, { key: 'run-1', step: 'checks', command: 1, body: 'waiting\n' });
    expect(noted).toMatchObject({ command: 1, body: 'waiting\n', end: 0 });
  });
});

describe('shownFromTail', () => {
  it('followed by later parts equals the window of the parts applied from offset 0', () => {
    const lines = kilobyteLines(LIVE_LOG_BYTES / 1024 + 100);
    const text = lines.join('');
    const cutAt = 150 * 1024;
    const readAt = 200 * 1024;
    const watched = applied([
      part(0, text.slice(0, cutAt)),
      part(cutAt, text.slice(cutAt, readAt)),
      part(readAt, text.slice(readAt)),
    ]);
    const from = 70 * 1024;
    const joined = shownFromTail('run-1', 'implement', undefined, text.slice(from, readAt), from, readAt);
    const caught = applyLogPart(joined, part(readAt, text.slice(readAt))) as ShownLog;
    expect(caught.end).toBe(watched.end);
    expect(caught.text).toBe(watched.text);
    expect(caught.body).toBe(watched.body);
  });

  it('joins a log with multi-byte characters mid-step and ends equal to the client that watched from the start', () => {
    const bytes = (text: string) => Buffer.byteLength(text);
    const first = '✓ passed → done …\n';
    const second = 'é ✓ next line\n';
    const third = '→ last\n';
    const watched = applied([part(0, first), part(bytes(first), second), part(bytes(first + second), third)]);
    const tail = first + second;
    const joined = shownFromTail('run-1', 'implement', undefined, tail, 0, bytes(tail));
    const caught = applyLogPart(joined, part(bytes(tail), third)) as ShownLog;
    expect(caught.text).toBe(watched.text);
    expect(caught.end).toBe(bytes(first + second + third));
    expect(caught.end).toBe(watched.end);
  });

  it('keeps the window start in bytes when it cuts a log of multi-byte lines', () => {
    const line = `${'✓'.repeat(100)}\n`;
    const lines = Array.from({ length: Math.ceil(LIVE_LOG_BYTES / Buffer.byteLength(line)) + 2 }, () => line);
    const shown = applied([part(0, lines.join(''))]);
    expect(shown.text.startsWith('✓')).toBe(true);
    expect(shown.start + Buffer.byteLength(shown.text)).toBe(shown.end);
  });

  it('puts the start where the read starts and the end where the file ends', () => {
    const shown = shownFromTail('run-1', 'implement', undefined, 'tail\n', 995, 1000);
    expect(shown).toMatchObject({ start: 995, end: 1000, text: 'tail\n' });
    expect(applyLogPart(shown, part(1000, 'more\n'))).toMatchObject({ text: 'tail\nmore\n', end: 1005 });
  });
});
