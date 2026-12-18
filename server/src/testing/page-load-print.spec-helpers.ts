import type { PageName } from './live-pages.spec-helpers';
import { BEFORE_FIGURES } from './page-load-before.spec-helpers';
import { SQLITE_FIGURES } from './page-load-sqlite.spec-helpers';
import type { BlockFigures } from './page-load-block.spec-helpers';
import type { FirstLoad, LoadName, UpdateFigures } from './page-load.spec-helpers';

const BEFORE_LOADS: Record<LoadName, { bytes: number; ms: number }> = BEFORE_FIGURES.loads;
const BEFORE_HOUR: Record<PageName, number> = BEFORE_FIGURES.hourBytes;
const SQLITE_LOADS: Record<LoadName, { bytes: number; ms: number }> = SQLITE_FIGURES.loads;
const SQLITE_HOUR: Record<PageName, number> = SQLITE_FIGURES.hourBytes;

function row(cells: (string | number)[]): string {
  return cells.map((cell, index) => (index === 0 ? String(cell).padEnd(44) : String(cell).padStart(20))).join('');
}

/** The absolute difference and the percentage of one figure; 'n/a' when there was nothing before. */
function change(before: number, after: number, digits: number): string {
  if (before === 0) return 'n/a';
  const sign = after >= before ? '+' : '';
  return `${sign}${(after - before).toFixed(digits)} (${sign}${(((after - before) / before) * 100).toFixed(1)}%)`;
}

/** One figure: before the pages applied parts, on SQLite, now, and the change of now against each of the two. */
function figureRow(name: string, before: number | undefined, sqlite: number | undefined, now: number, digits: number) {
  const shown = (value: number | undefined) => (value === undefined ? 'n/a' : value.toFixed(digits));
  return row([
    name,
    shown(before),
    shown(sqlite),
    now.toFixed(digits),
    before === undefined ? 'n/a' : change(before, now, digits),
    sqlite === undefined ? 'n/a' : change(sqlite, now, digits),
  ]);
}

/** The ms of each live update by change name; a change that ran several times under one name counts as their sum. */
function updateMs(updates: UpdateFigures[]): Map<string, number> {
  const total = new Map<string, number>();
  for (const update of updates) total.set(update.name, (total.get(update.name) ?? 0) + update.ms);
  return total;
}

/** The pages whose bytes over the fake hour are larger than before. */
export function grownHourBytes(hour: { bytes: Record<PageName, number> }): string[] {
  return Object.entries(hour.bytes)
    .filter(([name, bytes]) => bytes > BEFORE_HOUR[name as PageName])
    .map(([name]) => name);
}

/** Writes the figures before the pages applied parts, on SQLite and now, with the change of every one, as a table to stdout. */
export function printNumbers(
  loads: Record<LoadName, FirstLoad>,
  hour: { bytes: Record<PageName, number>; updates: UpdateFigures[]; block: BlockFigures },
): void {
  const lines = [
    '',
    'Before, on SQLite and now',
    row(['figure', 'before', 'sqlite', 'now', 'change/before', 'change/sqlite']),
  ];
  for (const [name, figure] of Object.entries(loads)) {
    const before = BEFORE_LOADS[name as LoadName];
    const sqlite = SQLITE_LOADS[name as LoadName];
    lines.push(figureRow(`first load bytes: ${name}`, before.bytes, sqlite.bytes, figure.bytes, 0));
    lines.push(figureRow(`first load ms: ${name}`, before.ms, sqlite.ms, figure.ms, 1));
  }
  for (const [name, bytes] of Object.entries(hour.bytes)) {
    const page = name as PageName;
    lines.push(figureRow(`fake hour bytes: ${name}`, BEFORE_HOUR[page], SQLITE_HOUR[page], bytes, 0));
  }
  for (const [name, ms] of updateMs(hour.updates)) {
    const before: number | undefined = BEFORE_FIGURES.updateMs[name as keyof typeof BEFORE_FIGURES.updateMs];
    const sqlite: number | undefined = SQLITE_FIGURES.updateMs[name as keyof typeof SQLITE_FIGURES.updateMs];
    lines.push(figureRow(`live update ms: ${name}`, before, sqlite, ms, 1));
  }
  const { block } = SQLITE_FIGURES;
  lines.push(
    figureRow('main loop longest block over the hour ms', undefined, block.longestMs, hour.block.longestMs, 1),
    figureRow('main loop blocked in all over the hour ms', undefined, block.totalMs, hour.block.totalMs, 1),
    figureRow('server_stalls rows written over the hour', undefined, block.stalls, hour.block.stalls, 0),
  );
  lines.push(
    '',
    'Not measured here',
    'Runs page as its own route: not measured; the figure above for "run list all" is the run list read that the Runs page makes.',
    "Server time per live update from its log line: not measured; the log line is written by the running server, so it can be read only after deploy. The publisher's own phase time per update above is the figure measured here.",
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}
