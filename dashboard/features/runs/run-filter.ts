import { parsePart } from '@contract/views/run-list';

/** The query that keeps the chosen part and the filter across a navigation: `?show=done&filter=auth`, or nothing while the address has neither. */
export function showQuery(params: URLSearchParams): string {
  const show = params.get('show');
  const filter = params.get('filter');
  const kept = new URLSearchParams();
  if (show !== null) kept.set('show', parsePart(show));
  if (filter) kept.set('filter', filter);
  const query = kept.toString();
  return query === '' ? '' : `?${query}`;
}
