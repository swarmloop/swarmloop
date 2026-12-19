import type { BacklogView } from '@contract/backlog/backlog';
import { useBacklog } from '../backlogs';

interface OverviewBacklog {
  /** The backlog's view, for its merge mode and whether it is paused; null while it loads. */
  view: BacklogView | null;
  /** Whether the signed-in person owns the backlog. */
  owner: boolean;
  login: string | null;
  onView: (view: BacklogView) => void;
}

/** The selected backlog's view with the signed-in login, read as the Backlog page reads them. */
export function useOverviewBacklog(name: string): OverviewBacklog {
  const { view, login, onView } = useBacklog(name);
  return { view, owner: login !== null && view !== null && login === view.owner, login, onView };
}
