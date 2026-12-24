import type { ListChanges } from './list-changes';

export type ReadinessId =
  | 'docker'
  | 'arch'
  | 'images'
  | 'disk'
  | 'paths'
  | 'ports'
  | 'model-credential'
  | 'code-host-token'
  | 'stalls'
  | 'backlog-pass';

export interface ReadinessItem {
  id: ReadinessId;
  status: 'ok' | 'warn' | 'fail';
  /** One line that says what was found. */
  line: string;
  /** The few words a tile shows, cut by the server from what it found. */
  short: string;
  /** One next step. For an `ok` item it says there is nothing to do. */
  action: string;
  /** The dashboard page that fixes the item, such as the card of a connection. */
  link?: string;
}

export interface ReadinessView {
  items: ReadinessItem[];
  /** When the result last changed; null while the first report is still being built. */
  changedAt: string | null;
}

/** What a readiness watcher is sent: the whole items or the items that changed, and when the result last changed. */
export interface ReadinessPart {
  items?: { items: ReadinessItem[] } | ListChanges<ReadinessItem>;
  changedAt: string | null;
}
