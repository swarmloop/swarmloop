import type { OverviewMilestonePick } from '@contract/api';

/** The word of the `milestone` URL that stands for All milestones. */
const ALL = 'all';

/**
 * The milestone a `milestone` word selects among a backlog's milestones: null for All milestones, the one the word
 * numbers, else the active one, else the first not accepted, else the last, for a missing or unknown word.
 */
export function pickMilestone(
  milestones: OverviewMilestonePick[],
  active: number | null,
  word: string | null,
): OverviewMilestonePick | null {
  if (word === ALL) return null;
  return (
    milestones.find((pick) => String(pick.number) === word) ??
    milestones.find((pick) => pick.number === active) ??
    milestones.find((pick) => pick.status !== 'accepted') ??
    milestones[milestones.length - 1] ??
    null
  );
}
