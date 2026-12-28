import { isStatsBucket, type StatsFigure, type StatsRangeWord } from '@contract/views/stats';
import type { Order, Sort } from './all-runs';
import type { BackTab } from './breakdowns/sends-back';
import type { Spend } from './breakdowns/money';
import { FIGURE_ORDER } from './figures/figures';

/** The page's choices as the URL words hold them, each at its default when the word is missing or unknown. */
export interface StatsChoices {
  range: StatsRangeWord;
  figure: StatsFigure;
  spend: Spend;
  back: BackTab;
  /** The day or hour a bar click picked (`YYYY-MM-DD` or `HH`), or null for none. */
  at: string | null;
  sort: Sort;
  order: Order;
}

/** A bar of these figures, clicked, shows the tasks or epics that started then. */
const PICKABLE: StatsFigure[] = ['tasks', 'epics', 'task-cost', 'task-time', 'first-try'];
const RANGE_WORDS: StatsRangeWord[] = ['1d', '7d', '30d', 'all'];
const SPEND_WORDS: Spend[] = ['work', 'step', 'model', 'effort', 'agent'];
const BACK_WORDS: BackTab[] = ['who', 'checks', 'ci'];
const SORT_WORDS: Sort[] = ['cost', 'sent-back', 'edits-through-the-shell', 'time', 'started'];

/** The one word among the valid ones that the value names, else the fallback. */
function oneOf<Word extends string>(value: string | null, valid: readonly Word[], fallback: Word): Word {
  return valid.find((word) => word === value) ?? fallback;
}

/**
 * The page's choices from the URL's words and its hash. A valid `figure` word wins; else the hash `#statistics` shows
 * Server stalls; else Spent.
 */
export function statsChoicesOf(words: URLSearchParams, hash: string): StatsChoices {
  const range = oneOf(words.get('range'), RANGE_WORDS, '30d');
  const at = words.get('at');
  return {
    range,
    figure: oneOf(words.get('figure'), FIGURE_ORDER, hash === '#statistics' ? 'stalls' : 'spent'),
    spend: oneOf(words.get('spend'), SPEND_WORDS, 'step'),
    back: oneOf(words.get('back'), BACK_WORDS, 'who'),
    at: at !== null && isStatsBucket(at, range) ? at : null,
    sort: oneOf(words.get('sort'), SORT_WORDS, 'cost'),
    order: words.get('order') === 'asc' ? 'asc' : 'desc',
  };
}

/** The day or hour and the unit a bar click picked: epics for the Epics figure, else tasks; none for a figure that cannot be picked. */
export function pickedOf(choices: StatsChoices): { key: string; unit: 'tasks' | 'epics' } | null {
  if (choices.at === null || !PICKABLE.includes(choices.figure)) return null;
  return { key: choices.at, unit: choices.figure === 'epics' ? 'epics' : 'tasks' };
}
