import type { OverviewMilestonePick } from '@contract/api';
import { pickMilestone } from '../../../components/ui/progress/pick-milestone';
import { useViewUrl } from '../../../lib/view-url';

/** The URL word that picks the tasks with no milestone. */
const ITEMS = 'items';

interface SelectedMilestone {
  /** The picked milestone; null is All milestones, or Backlog items. */
  pick: OverviewMilestonePick | null;
  /** True when the word picks Backlog items, which only a backlog with a task that has no milestone can do. */
  items: boolean;
  setMilestone: (selection: number | 'all' | 'items') => void;
}

/**
 * The milestone the `milestone` word selects, with the active one, else the first not done, for a missing or unknown word.
 * The word `items` selects Backlog items when the backlog has one (`hasItems`), else it falls back like an unknown word.
 */
export function useMilestoneWord(
  milestones: OverviewMilestonePick[],
  active: number | null,
  hasItems: boolean,
): SelectedMilestone {
  const { words, go } = useViewUrl();
  const word = words.get('milestone');
  const items = hasItems && word === ITEMS;
  return {
    pick: items ? null : pickMilestone(milestones, active, word),
    items,
    setMilestone: (selection) => go({ words: { milestone: String(selection) } }),
  };
}
