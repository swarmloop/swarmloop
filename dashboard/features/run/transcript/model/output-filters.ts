import type { StepEvent } from '@contract/steps/step-events';
import { outputRows, type OutputRow } from './action-rows';
import { groupByActor, groupByAttempt } from './model';

/** What the Output tab shows: everything, the commands, the edits or the agent's notes. */
export const OUTPUT_FILTERS = ['all', 'commands', 'edits', 'notes'] as const;

export type OutputFilter = (typeof OUTPUT_FILTERS)[number];

/** The words of each filter. */
export const FILTER_LABELS: Record<OutputFilter, string> = {
  all: 'All',
  commands: 'Commands',
  edits: 'Edits',
  notes: 'Notes',
};

/** The filter a row belongs to besides All. A card belongs to none: it shows under All only. */
function filterOf(row: OutputRow): Exclude<OutputFilter, 'all'> | null {
  if (row.row === 'note') {
    return 'notes';
  }
  if (row.row === 'fold') {
    return 'commands';
  }
  if (row.row === 'action') {
    return row.action === 'edit' ? 'edits' : 'commands';
  }
  return null;
}

/** How many actions and notes each filter shows. A folded line counts the reads and searches it holds. */
export function outputCounts(rows: OutputRow[]): Record<OutputFilter, number> {
  const counts = { all: 0, commands: 0, edits: 0, notes: 0 };
  for (const row of rows) {
    const filter = filterOf(row);
    if (filter) {
      counts[filter] += row.row === 'fold' ? row.rows.length : 1;
    }
  }
  counts.all = counts.commands + counts.edits + counts.notes;
  return counts;
}

/** A card the page links to: a problem (the chip and the problem links) and the agent's launch (its exchanges). It shows under every filter. */
function linkedTo(row: OutputRow): boolean {
  return row.row === 'card' && (row.item.problem !== null || row.item.bubble !== undefined);
}

/** The rows a filter shows, in their order. All keeps every card; another filter keeps only the cards a link leads to. */
export function rowsShown(rows: OutputRow[], filter: OutputFilter): OutputRow[] {
  return filter === 'all' ? rows : rows.filter((row) => filterOf(row) === filter || linkedTo(row));
}

/** How many rows the Output tab shows under All for these events: the number its chip carries before the tab is drawn. */
export function outputCountOf(events: StepEvent[]): number {
  const rows = groupByAttempt(events).flatMap((group) => outputRows(groupByActor(group.items)));
  return outputCounts(rows).all;
}
