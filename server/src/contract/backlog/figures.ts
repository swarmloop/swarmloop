import type { OverviewMilestone, OverviewMilestonePick, OverviewScope } from '../api';

export type BacklogGroup = 'working' | 'not-started' | 'done';

export interface BacklogFigures {
  backlog: string;
  /** The Overview's own scope of this backlog: state, main, active percent, milestones with their blocks. */
  scope: OverviewScope;
  /** The proposed milestones by number, with their blocks from the same computation (blocksByMilestone). */
  proposed: OverviewMilestonePick[];
  group: BacklogGroup;
  /** The milestone the list row speaks of: the active one while working, the next one not done when not started, the last one when done; null with no milestone. */
  shown: number | null;
  /** The active milestone's counts with blocked apart, from the Overview's whereWeAre; null with no active milestone. */
  active: OverviewMilestone | null;
  /** When the backlog last changed, as an ISO time. */
  changedAt: string;
}

export interface BacklogFiguresView {
  backlogs: BacklogFigures[];
  /** The Overview's All backlogs scope, for the switch's All backlogs pill. */
  all: OverviewScope;
}
