import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { useBacklog } from '../backlogs';

interface OverviewBacklog {
  /** The backlog's view, for its merge mode and whether it is paused; null while it loads. */
  view: BacklogView | null;
  /** Whether the signed-in person owns the backlog. */
  owner: boolean;
  login: string | null;
  onItems: (items: BacklogItemsPart) => void;
}

/** The selected backlog's view with the tasks of the picked milestone and the signed-in login, read as the Backlog page reads them. */
export function useOverviewBacklog(name: string, pick: number | null): OverviewBacklog {
  const { view, login, onItems } = useBacklog(name, pick);
  return { view, owner: login !== null && view !== null && login === view.owner, login, onItems };
}
