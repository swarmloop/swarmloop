import type { ReactElement } from 'react';
import Link from 'next/link';
import MuiLink from '@mui/material/Link';
import type { BacklogView } from '@contract/backlog/backlog';
import { reportPath } from '../../../lib/view-paths';
import { sectionTasks, type TaskSelection } from '../tasks/section-tasks';

/** The link to the newest report of the task merged last among the tasks the page shows; none while none has merged. */
export function NewestReport({
  view,
  selection,
}: {
  view: BacklogView;
  selection: TaskSelection;
}): ReactElement | null {
  const [newest] = sectionTasks(view, selection).merged;
  if (!newest || newest.status !== 'merged' || newest.runKey === null) {
    return null;
  }
  return (
    <MuiLink
      component={Link}
      href={reportPath(newest.runKey)}
      variant="caption"
      aria-label={`Newest report of ${newest.title}`}
      sx={{ flexShrink: 0, fontWeight: 600 }}
    >
      newest report →
    </MuiLink>
  );
}
