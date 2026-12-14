import type { FlowView } from '../api';
import type { LiveFlow, LiveLog, LiveLogNote, LiveLogPart, LiveSample, LiveUsage } from './live';

/** The bytes of an agent log a client keeps and shows. */
export const LIVE_LOG_BYTES = 128 * 1024;
/** The bytes of a check command's log a client keeps and shows. */
export const LIVE_CHECK_BYTES = 16 * 1024;
/** The lines of a check command's log that a server cuts for an agent or a push. */
export const LIVE_CHECK_LINES = 200;

type FlowFields = Record<string, unknown>;

function shownKeys(view: FlowFields): string[] {
  return Object.keys(view).filter((name) => view[name] !== undefined);
}

/** The whole page when the room has none yet, else only the top-level keys whose value differs; null when none does. */
export function flowPartOf(last: FlowView | undefined, next: FlowView): LiveFlow | null {
  if (!last) {
    return { key: next.key, view: next };
  }
  const before: FlowFields = { ...last };
  const after: FlowFields = { ...next };
  const changed: FlowFields = {};
  for (const name of shownKeys(after)) {
    if (JSON.stringify(before[name]) !== JSON.stringify(after[name])) {
      changed[name] = after[name];
    }
  }
  const removed = shownKeys(before).filter((name) => after[name] === undefined) as (keyof FlowView)[];
  if (Object.keys(changed).length === 0 && removed.length === 0) {
    return null;
  }
  return { key: next.key, changed: changed, removed };
}

/** The page after a message: a whole view replaces it; a part changes the page of its own run and is ignored on another. */
export function applyFlowPart(current: FlowView | null, part: LiveFlow): FlowView | null {
  if ('view' in part) {
    return part.view;
  }
  if (!current || current.key !== part.key) {
    return current;
  }
  const next: FlowFields = { ...current, ...part.changed };
  for (const name of part.removed) {
    delete next[name];
  }
  return next as unknown as FlowView;
}

/** The samples of both, one per time and source (the later one wins), oldest first. */
export function mergeSamples(kept: readonly LiveSample[], added: readonly LiveSample[]): LiveSample[] {
  const byMoment = new Map<string, LiveSample>();
  for (const sample of [...kept, ...added]) {
    byMoment.set(`${sample.at}\u0000${sample.source}`, sample);
  }
  return [...byMoment.values()].sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
}

/** One log as a client shows it: a window of the log file's text, and what the page reads from it. */
export interface ShownLog {
  key: string;
  step: string;
  command?: number;
  /** Where `text` starts in the log file, in bytes. */
  start: number;
  /** Where the log file ends as far as this client knows; the next part must start at or before it. */
  end: number;
  text: string;
  /** What the page shows: the note while one is up, else the text, with a line that says when earlier output is left out. */
  body: string;
  samples: LiveSample[];
  usage?: LiveUsage;
  /** True while `body` is a note. */
  note?: boolean;
}

/** The first line of a shown log that starts after the file's start. */
function leftOut(start: number): string {
  return `… ${start} bytes of earlier output are not shown; History has the whole log`;
}

function bodyOf(text: string, start: number): string {
  const shown = text === '' ? 'waiting for output\n' : text;
  return start > 0 ? `${leftOut(start)}\n${shown}` : shown;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The size of a text in bytes, the unit of every offset in a log: the file, the parts and the window. */
function byteSize(text: string): number {
  return encoder.encode(text).length;
}

/** The text from a byte offset on; empty when the offset is past its end. */
function fromByte(text: string, offset: number): string {
  return offset <= 0 ? text : decoder.decode(encoder.encode(text).subarray(offset));
}

/**
 * Where the last `bytes` bytes of the text begin, moved forward to a line start (or to a character start when the
 * window holds no newline): in bytes, and as the count of characters before it. Both 0 when the text fits.
 */
function windowStart(text: string, bytes: number): { bytes: number; chars: number } {
  const held = encoder.encode(text);
  if (held.length <= bytes) {
    return { bytes: 0, chars: 0 };
  }
  const from = held.length - bytes;
  const newline = held.indexOf(10, from - 1);
  let cut = newline < 0 ? from : newline + 1;
  while (newline < 0 && cut < held.length && (held[cut] & 0xc0) === 0x80) {
    cut++;
  }
  return { bytes: cut, chars: decoder.decode(held.subarray(0, cut)).length };
}

function windowed(
  base: Pick<ShownLog, 'key' | 'step' | 'command' | 'samples' | 'usage'>,
  start: number,
  end: number,
  text: string,
): ShownLog {
  const cut = windowStart(text, base.command === undefined ? LIVE_LOG_BYTES : LIVE_CHECK_BYTES);
  const kept = text.slice(cut.chars);
  return { ...base, start: start + cut.bytes, end, text: kept, body: bodyOf(kept, start + cut.bytes) };
}

/** The log a client builds from a read of the log's tail: `from` is where the read starts and `length` where the whole file ends. */
export function shownFromTail(
  key: string,
  step: string,
  command: number | undefined,
  tail: string,
  from: number,
  length: number,
): ShownLog {
  const base = { key, step, ...(command === undefined ? {} : { command }), samples: [] };
  return windowed(base, from, Math.max(length, from + byteSize(tail)), tail);
}

/**
 * The shown log after a part. A part at 0 starts the log over; a later part adds only the bytes past the end it
 * already has. 'gap' when there is no log yet or the part starts past its end: the client reads the tail first.
 */
export function applyLogPart(shown: ShownLog | undefined, part: LiveLogPart): ShownLog | 'gap' {
  const own = { key: part.key, step: part.step, ...(part.command === undefined ? {} : { command: part.command }) };
  if (part.at === 0) {
    return windowed({ ...own, samples: part.samples ?? [], usage: part.usage }, 0, byteSize(part.text), part.text);
  }
  if (!shown || part.at > shown.end) {
    return 'gap';
  }
  const added = fromByte(part.text, shown.end - part.at);
  const base = { ...own, samples: mergeSamples(shown.samples, part.samples ?? []), usage: part.usage ?? shown.usage };
  return windowed(base, shown.start, shown.end + byteSize(added), shown.text + added);
}

/**
 * The shown log with a note in place of its text until the next part. A note without a body adds its samples and usage
 * and leaves the text as it is; a log that has no text shows an empty body, and one that shows a note goes back to its text.
 */
export function applyLogNote(shown: ShownLog | undefined, note: LiveLogNote): ShownLog {
  const own = { key: note.key, step: note.step, ...(note.command === undefined ? {} : { command: note.command }) };
  const kept = shown ?? { ...own, start: 0, end: 0, text: '', body: '', samples: [] };
  const usage = note.usage ?? kept.usage;
  if (note.body === undefined) {
    const body = kept.text === '' ? '' : bodyOf(kept.text, kept.start);
    return {
      ...kept,
      body,
      note: false,
      samples: mergeSamples(note.restart ? [] : kept.samples, note.samples ?? []),
      usage,
    };
  }
  return { ...kept, body: note.body, note: true, usage };
}

/** True for a part, false for a note. */
export function isLogPart(entry: LiveLog): entry is LiveLogPart {
  return 'at' in entry;
}
