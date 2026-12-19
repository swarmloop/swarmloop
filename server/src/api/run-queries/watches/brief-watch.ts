import type { RunBriefView } from '../../../contract/views/run-brief';
import type { WatchDefinition } from '../../../live/watch-registry';
import { partWatch } from './part-watch';

/** The watched brief and plan of a run: moved by what the brief and tasks parts of the run page are built from. */
export function briefWatch(read: (key: string) => Promise<RunBriefView>): WatchDefinition {
  return partWatch(read, ['brief', 'tasks']);
}
