import { useViewUrl } from '../../../lib/view-url';
import { OUTPUT_FILTERS, type OutputFilter } from './model/output-filters';

/** The query word that names the filter of the Output tab. */
const FILTER_WORD = 'filter';

/** The filter the URL names. An absent or unknown word reads as All. */
export function filterOf(words: URLSearchParams): OutputFilter {
  const word = words.get(FILTER_WORD);
  return OUTPUT_FILTERS.find((filter) => filter === word) ?? 'all';
}

/** The filter of the Output tab and how to choose another: a new history entry, with no word for All. */
export function useOutputFilter(): [OutputFilter, (filter: OutputFilter) => void] {
  const { words, go } = useViewUrl();
  return [filterOf(words), (filter) => go({ words: { [FILTER_WORD]: filter === 'all' ? null : filter } })];
}
