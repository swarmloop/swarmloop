import type { ReactElement } from 'react';
import Link from 'next/link';
import MuiLink from '@mui/material/Link';
import type { BacklogView } from '@contract/backlog/backlog';
import { reportPath } from '../../../lib/view-paths';

/** The link to the newest report of the task that closed one of the listed requirements last; none while no task closed one. */
export function NewestReport({ view }: { view: BacklogView }): ReactElement | null {
  const closing = view.requirements.flatMap((requirement) => requirement.closedBy).at(-1);
  if (!closing) {
    return null;
  }
  return (
    <MuiLink
      component={Link}
      href={reportPath(closing.key)}
      variant="caption"
      aria-label={`Newest report of ${closing.title}`}
      sx={{ flexShrink: 0, fontWeight: 600 }}
    >
      newest report →
    </MuiLink>
  );
}
