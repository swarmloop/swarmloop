import type { ReactElement } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { reportPath } from '../../../lib/view-paths';
import { FoldedSection } from './folded-section';
import { RequirementList } from './requirement-list';

/** The link to the newest report of the task that closed one of the listed requirements last; none while no task closed one. */
function NewestReport({ view }: { view: BacklogView }): ReactElement | null {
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

/** The sections folded under the board: the requirements of each milestone. */
export function BacklogSections({ view }: { view: BacklogView }): ReactElement {
  return (
    <Box component="section" aria-label="Backlog" sx={{ minWidth: 0, display: 'grid', gap: 1 }}>
      <FoldedSection title="Requirements" count={view.requirements.length} action={<NewestReport view={view} />}>
        {view.milestones.map((item) => {
          const own = view.requirements.filter((requirement) => requirement.milestone === item.number);
          return own.length === 0 ? null : (
            <Box key={item.number} sx={{ mb: 1 }}>
              <Typography variant="subtitle2" component="h3">{`M${item.number} · ${item.title}`}</Typography>
              <RequirementList requirements={own} />
            </Box>
          );
        })}
      </FoldedSection>
    </Box>
  );
}
