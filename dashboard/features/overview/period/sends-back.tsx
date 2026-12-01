import type { ReactElement } from 'react';
import type { OverviewReturnSource } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { figureSx } from '../format';
import { Placeholders } from '../sections/section-state';

const COLORS = { check: 'var(--chart-active)', reviewer: 'var(--chart-returns)' } as const;

function sourceName(source: OverviewReturnSource): string {
  const name = source.kind === 'reviewer' ? `${source.name} reviewer` : source.name;
  return source.retired ? `${name} (retired)` : name;
}

function SourceBar({ source, max }: { source: OverviewReturnSource; max: number }): ReactElement {
  return (
    <Box component="li" sx={{ display: 'grid', gridTemplateColumns: '1fr auto', columnGap: 1, rowGap: 0.25 }}>
      <Typography variant="body2">{sourceName(source)}</Typography>
      <Typography variant="body2" sx={figureSx}>
        {source.count}
      </Typography>
      <Box sx={{ gridColumn: '1 / -1', height: 8, borderRadius: 1, bgcolor: 'action.hover' }}>
        <Box
          data-testid="sends-back-bar"
          data-kind={source.kind}
          sx={{ height: '100%', width: `${max > 0 ? (source.count / max) * 100 : 0}%`, bgcolor: COLORS[source.kind] }}
        />
      </Box>
    </Box>
  );
}

/** What sends work back: the range's returns by source, the largest first. */
export function SendsBack({ sources }: { sources: OverviewReturnSource[] | undefined }): ReactElement {
  const max = Math.max(0, ...(sources ?? []).map((source) => source.count));
  return (
    <Box
      component="section"
      aria-label="What sends work back"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
    >
      <Typography variant="subtitle2" component="h2">
        What sends work back
      </Typography>
      {sources === undefined ? (
        <Placeholders count={4} height={30} testId="sends-back-placeholder" grid={false} />
      ) : sources.length === 0 ? (
        <Typography color="text.secondary">Nothing sent work back</Typography>
      ) : (
        <>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {sources.map((source) => (
              <SourceBar key={source.name} source={source} max={max} />
            ))}
          </Box>
          <Typography variant="body2" color="text.secondary">
            One return can name several sources, so the bars can add up to more than the returns.
          </Typography>
        </>
      )}
    </Box>
  );
}
