import type { ReactElement } from 'react';
import type { OverviewSentBack } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { cardSx, overlineSx } from '../card-style';
import { figureSx } from '../figure-style';
import { Segments } from '../../../components/ui/progress/segments';

const SOURCES = [
  { key: 'review', label: 'code review', color: 'var(--chart-active)' },
  { key: 'checks', label: 'checks', color: 'info.main' },
  { key: 'pipeline', label: 'pipeline', color: 'text.secondary' },
] as const;

/** What was sent back before main: the count, one bar split by source, and the three sources. */
export function SentBack({ sentBack }: { sentBack: OverviewSentBack }): ReactElement {
  return (
    <Box
      component="section"
      aria-label="Sent back before main"
      sx={{ ...cardSx, display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      <Typography component="h2" sx={overlineSx}>
        Sent back before main
      </Typography>
      {sentBack.total === 0 ? (
        <Typography color="text.secondary">Nothing was sent back</Typography>
      ) : (
        <>
          <Typography
            component="p"
            sx={{ fontSize: { xs: '2rem', md: '2.5rem' }, fontWeight: 600, lineHeight: 1.1, letterSpacing: '-0.03em' }}
          >
            {sentBack.total}
          </Typography>
          <Segments
            shape="bar"
            label="Sent back"
            segments={SOURCES.map((source) => ({ ...source, value: sentBack[source.key] }))}
          />
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 3 }}>
            {SOURCES.map((source) => (
              <Typography component="li" variant="body2" key={source.key} sx={{ color: 'text.secondary' }}>
                <Box
                  component="span"
                  sx={{ ...figureSx, color: source.key === 'pipeline' ? 'text.primary' : source.color }}
                >
                  {sentBack[source.key]}
                </Box>{' '}
                {source.label}
              </Typography>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
