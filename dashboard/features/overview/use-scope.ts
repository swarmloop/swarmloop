import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import { pickMilestone } from '../../components/ui/progress/pick-milestone';
import { useViewUrl } from '../../lib/view-url';
import { useSelectedBacklog } from '../shell';

interface SelectedScope {
  /** The selected backlog's scope; null when no backlog is selected or the answer holds no scope for it. */
  scope: OverviewScope | null;
  /** The selected milestone; null is All milestones. */
  milestone: OverviewMilestonePick | null;
  setMilestone: (number: number | 'all') => void;
}

/** The scope of the selected backlog and the milestone the `milestone` word selects, with the default for a missing or unknown word. */
export function useScope(scopes: OverviewScope[]): SelectedScope {
  const { words, go } = useViewUrl();
  const { name } = useSelectedBacklog();
  const scope = name === null ? null : (scopes.find((entry) => entry.backlog === name) ?? null);
  const milestone =
    scope === null ? null : pickMilestone(scope.milestones, scope.activeMilestone, words.get('milestone'));
  return {
    scope,
    milestone,
    setMilestone: (number) => go({ words: { milestone: String(number) } }),
  };
}
