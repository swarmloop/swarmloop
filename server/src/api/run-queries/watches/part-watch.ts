import { viewRead } from '../../../contract/views/live-parts';
import type { LiveChange } from '../../../live/change';
import type { WatchDefinition } from '../../../live/watch-registry';
import { touches, type PartSources } from '../flow-parts';

/**
 * A watched view of one run: the whole view first, then the keys of the route's answer that differ.
 * It is read again when a change of the run moves what the view is built from.
 */
export function partWatch<T extends object>(read: (key: string) => Promise<T>, sources: PartSources): WatchDefinition {
  const watched = viewRead<string, T>((key) => read(key));
  return {
    first: (query, login) => watched.first(query as string, login),
    next: (query, login, state) => watched.next(query as string, login, state as T),
    heeds: (changes: LiveChange[], _backlog, query) =>
      changes.some((change) => change.key === query && touches(sources, change)),
    payload: (query, part) => ({ key: query, part }),
  };
}
