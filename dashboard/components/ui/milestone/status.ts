import type { OverviewBlock } from '@contract/api';
import type { MilestoneStatus } from '@contract/backlog/backlog';
import type { StateWord } from '@contract/states/state-words';

const WORDS = {
  'In progress': { word: 'In progress', tip: '', tone: 'working', icon: 'working' },
  Paused: { word: 'Paused', tip: '', tone: 'neutral', icon: 'paused' },
  Done: { word: 'Done', tip: '', tone: 'done', icon: 'merged' },
  'Not started': { word: 'Not started', tip: '', tone: 'neutral', icon: 'not-started' },
} satisfies Record<string, StateWord>;

/**
 * The word and icon of a milestone, for its card and its row in the list: Done for a finished one (accepted, or all
 * finished for All milestones), Not started while none of its tasks has started, else Paused in a paused backlog and In
 * progress in any other.
 */
export function milestoneStatus(paused: boolean, { time }: OverviewBlock, status?: MilestoneStatus): StateWord {
  if (status === 'accepted' || time.finished) return WORDS.Done;
  if (time.startedAt === null) return WORDS['Not started'];
  return paused ? WORDS.Paused : WORDS['In progress'];
}
