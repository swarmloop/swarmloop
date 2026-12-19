import type { MilestoneStatus } from '@contract/backlog/backlog';
import type { StateIcon } from '@contract/states/run-state';

/** The status icon of a milestone: active is working, accepted is done, queued and proposed are not started. */
export function milestoneIcon(status: MilestoneStatus): StateIcon {
  switch (status) {
    case 'active':
      return 'working';
    case 'accepted':
      return 'merged';
    case 'queued':
    case 'proposed':
      return 'not-started';
  }
}
