import type { ReactElement } from 'react';
import type { OverviewSentBack } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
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
      sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}
    >
      <Typography variant="subtitle2" component="h2">
        Sent back before main
      </Typography>
      {sentBack.total === 0 ? (
        <Typography color="text.secondary">Nothing was sent back</Typography>
      ) : (
        <>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }}>
            <Typography variant="h5" component="p" sx={figureSx}>
              {sentBack.total}
            </Typography>
            <Typography color="text.secondary">times sent back</Typography>
          </Box>
          <Segments
            shape="bar"
            label="Sent back"
            segments={SOURCES.map((source) => ({ ...source, value: sentBack[source.key] }))}
          />
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            {SOURCES.map((source) => (
              <Box component="li" key={source.key} sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}>
                <Box aria-hidden sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: source.color }} />
                <Typography variant="body2">{source.label}</Typography>
                <Typography variant="body2" sx={figureSx}>
                  {sentBack[source.key]}
                </Typography>
              </Box>
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
