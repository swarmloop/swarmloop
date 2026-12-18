import type { OverviewMilestonePick } from '@contract/api';
import { pickMilestone } from '../../../components/ui/progress/pick-milestone';
import { useViewUrl } from '../../../lib/view-url';

interface SelectedMilestone {
  /** The picked milestone; null is All milestones. */
  pick: OverviewMilestonePick | null;
  setMilestone: (number: number | 'all') => void;
}

/** The milestone the `milestone` word selects, with the active one, else the first not done, for a missing or unknown word. */
export function useMilestoneWord(milestones: OverviewMilestonePick[], active: number | null): SelectedMilestone {
  const { words, go } = useViewUrl();
  return {
    pick: pickMilestone(milestones, active, words.get('milestone')),
    setMilestone: (number) => go({ words: { milestone: String(number) } }),
  };
}
