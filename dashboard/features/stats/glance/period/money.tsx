import type { ReactElement } from 'react';
import type { OverviewMoney } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../../../lib/format/format';
import { figureSx, sharePercent } from '../format';
import { Placeholders } from '../sections/section-state';

const LINES: { key: keyof OverviewMoney; words: string; opacity: number }[] = [
  { key: 'reviewers', words: 'Reviewers with their report', opacity: 1 },
  { key: 'code', words: 'Writing code and fixing returns', opacity: 0.7 },
  { key: 'planning', words: 'Planning and research', opacity: 0.45 },
  { key: 'backlogPlanner', words: 'Backlog planner', opacity: 0.25 },
];

/** Where the money goes: the range's spend in one bar and four lines that add up to it. */
export function Money({ spend }: { spend: OverviewMoney | undefined }): ReactElement {
  const total = spend ? LINES.reduce((sum, line) => sum + spend[line.key], 0) : 0;
  return (
    <Box
      component="section"
      aria-label="Where the money goes"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      <Typography variant="subtitle2" component="h2">
        Where the money goes
      </Typography>
      {spend === undefined ? (
        <Placeholders count={5} height={24} testId="money-placeholder" grid={false} />
      ) : (
        <>
          <Box
            role="img"
            aria-label="Spend by group"
            sx={{ display: 'flex', height: 12, borderRadius: 1, overflow: 'hidden' }}
          >
            {LINES.map((line) => (
              <Box
                key={line.key}
                sx={{ flex: spend[line.key], bgcolor: 'var(--chart-money)', opacity: line.opacity }}
              />
            ))}
          </Box>
          <Box
            component="ul"
            sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }}
          >
            {LINES.map((line) => (
              <Typography key={line.key} component="li" variant="body2" sx={{ display: 'flex', gap: 1 }}>
                <span>{line.words}</span>
                <Box component="span" sx={{ ...figureSx, ml: 'auto', color: 'secondary.main' }}>
                  {`${money(spend[line.key])} · ${sharePercent(spend[line.key], total)}`}
                </Box>
              </Typography>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
