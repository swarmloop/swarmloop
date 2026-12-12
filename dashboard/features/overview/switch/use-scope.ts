import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import { useViewUrl } from '../../../lib/view-url';

interface SelectedScope {
  /** The selected backlog's scope, or All backlogs; null when the answer holds no scope. */
  scope: OverviewScope | null;
  /** The selected milestone; null is All milestones (and always the case for All backlogs). */
  milestone: OverviewMilestonePick | null;
  setBacklog: (name: string) => void;
  setMilestone: (number: number | 'all') => void;
}

const ALL = 'all';

function defaultScope(scopes: OverviewScope[]): OverviewScope | null {
  const named = scopes.filter((scope) => scope.backlog !== null);
  return (
    named.find((scope) => scope.activeMilestone !== null) ?? scopes.find((scope) => scope.backlog === null) ?? null
  );
}

function pickScope(scopes: OverviewScope[], word: string | null): OverviewScope | null {
  if (word === null) return defaultScope(scopes);
  const wanted = scopes.find((scope) => (word === ALL ? scope.backlog === null : scope.backlog === word));
  return wanted ?? defaultScope(scopes);
}

function defaultMilestone(scope: OverviewScope): OverviewMilestonePick | null {
  const { milestones } = scope;
  return (
    milestones.find((pick) => pick.number === scope.activeMilestone) ??
    milestones.find((pick) => pick.status !== 'accepted') ??
    milestones[milestones.length - 1] ??
    null
  );
}

function pickMilestone(scope: OverviewScope, word: string | null): OverviewMilestonePick | null {
  if (word === ALL) return null;
  const wanted = scope.milestones.find((pick) => String(pick.number) === word);
  return wanted ?? defaultMilestone(scope);
}

/** The backlog and milestone the `backlog` and `milestone` words select, with the defaults for a missing or unknown word. */
export function useScope(scopes: OverviewScope[]): SelectedScope {
  const { words, go } = useViewUrl();
  const scope = pickScope(scopes, words.get('backlog'));
  const milestone = scope === null || scope.backlog === null ? null : pickMilestone(scope, words.get('milestone'));
  return {
    scope,
    milestone,
    setBacklog: (name) => go({ words: { backlog: name, milestone: null } }),
    setMilestone: (number) => go({ words: { milestone: String(number) } }),
  };
}
