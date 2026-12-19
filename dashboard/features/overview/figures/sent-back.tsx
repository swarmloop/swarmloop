import type { ReactElement } from 'react';
import type { OverviewSentBack } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { CardLabel } from '../../../components/ui/cards/card-label';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { FigureText } from '../../../components/ui/cards/figure-text';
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
    <FigureCard
      component="section"
      aria-label="Sent back before main"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      <CardLabel component="h2">Sent back before main</CardLabel>
      {sentBack.total === 0 ? (
        <Typography color="text.secondary">Nothing was sent back</Typography>
      ) : (
        <>
          <FigureText figure={sentBack.total} mono={false} />
          <Segments
            shape="bar"
            label="Sent back"
            segments={SOURCES.map((source) => ({ ...source, value: sentBack[source.key] }))}
          />
          <Box
            component="ul"
            sx={{
              listStyle: 'none',
              m: 0,
              p: 0,
              display: 'grid',
              gridTemplateColumns: 'repeat(3, auto)',
              justifyContent: 'space-between',
              gap: 3,
            }}
          >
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
    </FigureCard>
  );
}
