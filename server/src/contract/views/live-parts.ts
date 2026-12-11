import type { FlowView } from '../api';
import type { LiveFlow, LiveLog, LiveLogNote, LiveLogPart, LiveSample, LiveUsage } from './live';

/** The lines of an agent log a client keeps and shows. */
export const LIVE_LOG_LINES = 2000;
/** The lines of a check command's log a client keeps and shows. */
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
  /** Where `text` starts in the log file, in characters. */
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
  return `… ${Math.max(1, Math.round(start / 1024))} KB of earlier output is not shown; History has the whole log`;
}

function bodyOf(text: string, start: number): string {
  const shown = text === '' ? 'waiting for output\n' : text;
  return start > 0 ? `${leftOut(start)}\n${shown}` : shown;
}

/** Where the last `lines` lines of the text begin. */
function windowStart(text: string, lines: number): number {
  let from = text.endsWith('\n') ? text.length - 1 : text.length;
  for (let counted = 0; counted < lines; counted++) {
    const found = from > 0 ? text.lastIndexOf('\n', from - 1) : -1;
    if (found < 0) {
      return 0;
    }
    from = found;
  }
  return from + 1;
}

function windowed(
  base: Pick<ShownLog, 'key' | 'step' | 'command' | 'samples' | 'usage'>,
  start: number,
  end: number,
  text: string,
): ShownLog {
  const cut = windowStart(text, base.command === undefined ? LIVE_LOG_LINES : LIVE_CHECK_LINES);
  const kept = text.slice(cut);
  return { ...base, start: start + cut, end, text: kept, body: bodyOf(kept, start + cut) };
}

/** The log a client builds from a read of the log's tail: `length` is where the whole file ends. */
export function shownFromTail(
  key: string,
  step: string,
  command: number | undefined,
  tail: string,
  length: number,
): ShownLog {
  const base = { key, step, ...(command === undefined ? {} : { command }), samples: [] };
  return windowed(base, Math.max(0, length - tail.length), Math.max(length, tail.length), tail);
}

/**
 * The shown log after a part. A part at 0 starts the log over; a later part adds only the characters past the end it
 * already has. 'gap' when there is no log yet or the part starts past its end: the client reads the tail first.
 */
export function applyLogPart(shown: ShownLog | undefined, part: LiveLogPart): ShownLog | 'gap' {
  const own = { key: part.key, step: part.step, ...(part.command === undefined ? {} : { command: part.command }) };
  if (part.at === 0) {
    return windowed({ ...own, samples: part.samples ?? [], usage: part.usage }, 0, part.text.length, part.text);
  }
  if (!shown || part.at > shown.end) {
    return 'gap';
  }
  const added = part.text.slice(shown.end - part.at);
  const base = { ...own, samples: mergeSamples(shown.samples, part.samples ?? []), usage: part.usage ?? shown.usage };
  return windowed(base, shown.start, shown.end + added.length, shown.text + added);
}

/** The shown log with a note in place of its text until the next part. */
export function applyLogNote(shown: ShownLog | undefined, note: LiveLogNote): ShownLog {
  const own = { key: note.key, step: note.step, ...(note.command === undefined ? {} : { command: note.command }) };
  const kept = shown ?? { ...own, start: 0, end: 0, text: '', body: '', samples: [] };
  return { ...kept, body: note.body, note: true, usage: note.usage ?? kept.usage };
}

/** True for a part, false for a note. */
export function isLogPart(entry: LiveLog): entry is LiveLogPart {
  return 'at' in entry;
}
