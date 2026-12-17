import type { OverviewMilestonePick } from '@contract/api';
import { useViewUrl } from '../../../lib/view-url';

interface SelectedMilestone {
  /** The picked milestone; null is All milestones. */
  pick: OverviewMilestonePick | null;
  setMilestone: (number: number | 'all') => void;
}

const ALL = 'all';

function defaultPick(milestones: OverviewMilestonePick[], active: number | null): OverviewMilestonePick | null {
  return (
    milestones.find((pick) => pick.number === active) ??
    milestones.find((pick) => pick.status !== 'accepted') ??
    milestones[milestones.length - 1] ??
    null
  );
}

/** The milestone the `milestone` word selects, with the active one, else the first not done, for a missing or unknown word. */
export function useMilestoneWord(milestones: OverviewMilestonePick[], active: number | null): SelectedMilestone {
  const { words, go } = useViewUrl();
  const word = words.get('milestone');
  const wanted = word === null ? undefined : milestones.find((pick) => String(pick.number) === word);
  return {
    pick: word === ALL ? null : (wanted ?? defaultPick(milestones, active)),
    setMilestone: (number) => go({ words: { milestone: String(number) } }),
  };
}
