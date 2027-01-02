import type { OverviewMilestonePick } from '@contract/api';
import type { BacklogShown } from '@contract/backlog/backlog';
import { pickMilestone } from '../../../components/ui/progress/pick-milestone';
import { useViewUrl } from '../../../lib/view-url';

/** The URL word that picks the tasks with no milestone. */
const ITEMS = 'items';

interface SelectedMilestone {
  /** The picked milestone; null is All milestones, or Backlog items. */
  pick: OverviewMilestonePick | null;
  /** True when the word picks Backlog items, which every backlog has. */
  items: boolean;
  setMilestone: (selection: number | 'all' | 'items') => void;
}

/** The milestone word a backlog read is made with: what the page shows, so the page and the list on the left share one read. */
export function shownWord(items: boolean, pick: OverviewMilestonePick | null): BacklogShown {
  return items ? 'items' : (pick?.number ?? 'all');
}

/**
 * The milestone the `milestone` word selects, with the active one, else the first not done, for a missing or unknown word.
 * The word `items` selects Backlog items, also when it holds no task.
 */
export function useMilestoneWord(milestones: OverviewMilestonePick[], active: number | null): SelectedMilestone {
  const { words, go } = useViewUrl();
  const word = words.get('milestone');
  const items = word === ITEMS;
  return {
    pick: items ? null : pickMilestone(milestones, active, word),
    items,
    setMilestone: (selection) => go({ words: { milestone: String(selection) } }),
  };
}
