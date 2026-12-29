'use client';

import { useEffect, useMemo } from 'react';
import { isRunOutcomeFilter, parsePart } from '@contract/views/run-list';
import type { EndedRange, Part, RunOutcomeFilter, RunsQuery } from '@contract/views/run-list';
import { useViewUrl } from '../../../lib/view-url';
import { useRunsList } from '../list-context';

/** The runs-url words as the page reads them; `ended` holds local days, `YYYY-MM-DD`, either side may be empty. */
export interface RunsView {
  part: Part;
  q: string;
  backlog: string;
  outcome: RunOutcomeFilter | null;
  ended: { from: string; to: string } | null;
  from: string;
}

/** The words a change writes; null removes a word. */
export type RunsWords = Partial<Record<'show' | 'filter' | 'backlog' | 'outcome' | 'ended' | 'from', string | null>>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function localDate(day: string, endOfDay: boolean): Date | null {
  if (!DAY.test(day)) return null;
  const [year, month, date] = day.split('-').map(Number);
  const at = endOfDay ? new Date(year, month - 1, date, 23, 59, 59, 999) : new Date(year, month - 1, date);
  return at.getFullYear() === year && at.getMonth() === month - 1 && at.getDate() === date ? at : null;
}

/** Reads `<day>..<day>` in local days; null for anything else, and for two open sides. */
function readEnded(word: string | null): RunsView['ended'] {
  const sides = (word ?? '').split('..');
  if (sides.length !== 2 || (sides[0] === '' && sides[1] === '')) return null;
  const valid = sides.every((side, index) => side === '' || localDate(side, index === 1) !== null);
  return valid ? { from: sides[0], to: sides[1] } : null;
}

/** The view the URL words name; a word it cannot read is ignored. */
export function readView(words: URLSearchParams): RunsView {
  const outcome = words.get('outcome') ?? '';
  return {
    part: parsePart(words.get('show')),
    q: words.get('filter') ?? '',
    backlog: words.get('backlog') ?? '',
    outcome: isRunOutcomeFilter(outcome) ? outcome : null,
    ended: readEnded(words.get('ended')),
    from: words.get('from') ?? '',
  };
}

/** The range of ISO instants of local days: from the start of the first day to the end of the last. */
function endedRange(ended: NonNullable<RunsView['ended']>): EndedRange {
  return {
    from: ended.from === '' ? null : (localDate(ended.from, false)?.toISOString() ?? null),
    to: ended.to === '' ? null : (localDate(ended.to, true)?.toISOString() ?? null),
  };
}

/** What `GET /runs` is asked for the view. */
export function queryOf(view: RunsView): RunsQuery {
  return {
    part: view.part,
    q: view.q,
    ...(view.from === '' ? {} : { cursor: view.from }),
    ...(view.backlog === '' ? {} : { backlog: view.backlog }),
    ...(view.outcome === null ? {} : { outcome: view.outcome }),
    ...(view.ended === null ? {} : { ended: endedRange(view.ended) }),
  };
}

/**
 * The view of the Runs page from the URL, and `change` to write words as one history entry. A change of the part,
 * the search or a filter drops `from`, the cursor of the older query. A change of the backlog filter, to a name or to All,
 * also drops the `in` word, so the header follows the filter. Each view is shown on the shell's list until the page is left.
 */
export function useRunsView(): { view: RunsView; change: (words: RunsWords) => void } {
  const { words, go } = useViewUrl();
  const { showList } = useRunsList();
  const wordsKey = words.toString();
  const view = useMemo(() => readView(new URLSearchParams(wordsKey)), [wordsKey]);
  useEffect(() => {
    const { part, q, cursor, ...filters } = queryOf(view);
    showList(part, q, filters, cursor);
  }, [view, showList]);
  // Leaving the page gives the shell's list back to the active view, so no filtered or paged view is read again on every live change.
  useEffect(() => () => showList('active', ''), [showList]);
  return {
    view,
    change: (change) =>
      go({
        words: {
          ...(change.from === undefined ? { from: null } : {}),
          ...(change.backlog === undefined ? {} : { in: null }),
          ...change,
        },
      }),
  };
}
