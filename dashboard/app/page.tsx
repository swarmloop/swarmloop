'use client';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import { type Theme, ThemeProvider, createTheme } from '@mui/material/styles';
import Link from 'next/link';
import {
  DoneLately,
  Money,
  NeedsYou,
  OverviewFooter,
  OverviewHeader,
  PeriodChart,
  RunningNow,
  SendsBack,
  Units,
  WhereWeAre,
  WorthKnowing,
  useOverview,
  useOverviewRange,
} from '../features/overview';
import { ReadinessLine } from '../features/readiness';
import { useLiveBridge } from '../features/shell';
import { usePhone } from '../lib/appearance/use-phone';
import { HOSTS } from './login/hosts';

/** The parts of the Overview and how many of the six columns each takes at 1440 px: the rows are 2+4, 4+2, 3+3 and 4+2. */
const SPANS = { where: 2, running: 4, period: 4, units: 2, sends: 3, money: 3, done: 4, worth: 2 } as const;

/** The app bar (64 px) and the main area's vertical padding (24 px twice). */
const CHROME = '112px';

const BODY = '0.875rem';

/** The page reads in three sizes: the figure (40 px), body and caption, so the default text and the small buttons are body. */
const pageTheme = (outer: Theme): Theme =>
  createTheme(outer, {
    typography: { body1: { fontSize: BODY } },
    components: {
      MuiButton: { styleOverrides: { sizeSmall: { fontSize: BODY } } },
      MuiToggleButton: { styleOverrides: { sizeSmall: { fontSize: BODY } } },
    },
  });

export default function HomePage(): React.ReactElement {
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  // The same counts as the run list's switch, so a subtask is never counted on its own.
  const all = useLiveBridge((snapshot) => snapshot.counts.all);
  const empty = loaded && all === 0;
  const phone = usePhone();
  const [range, setRange] = useOverviewRange();
  const view = useOverview(range);
  const part = (span: number, content: React.ReactElement): React.ReactElement => (
    <Box sx={{ gridColumn: phone ? 'auto' : `span ${span}`, minWidth: 0 }}>{content}</Box>
  );

  return (
    <ThemeProvider theme={pageTheme}>
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          // From 900 px short content fills the viewport so the footer sits at its foot; the page grows with its parts and scrolls down, never clipped.
          ...(phone ? {} : { minHeight: `calc(100vh - ${CHROME})` }),
          typography: 'body2',
        }}
      >
        <OverviewHeader range={range} onRange={setRange} />
        <NeedsYou />
        <Box
          sx={{
            display: 'grid',
            gap: 2,
            gridTemplateColumns: phone ? 'minmax(0, 1fr)' : 'repeat(6, minmax(0, 1fr))',
          }}
        >
          {part(SPANS.where, <WhereWeAre milestones={view?.milestones} />)}
          {part(SPANS.running, <RunningNow running={view?.running} />)}
          {part(SPANS.period, <PeriodChart period={view?.period} range={view?.range} />)}
          {part(SPANS.units, <Units units={view?.units} />)}
          {part(SPANS.sends, <SendsBack sources={view?.returns} />)}
          {part(SPANS.money, <Money spend={view?.money} />)}
          {part(SPANS.done, <DoneLately />)}
          {part(SPANS.worth, <WorthKnowing facts={view?.facts} />)}
        </Box>
        {empty ? (
          <Box>
            <Typography variant="body2" color="text.secondary">
              No runs yet. New run, top right, starts one.
            </Typography>
            <Button component={Link} href="/connections" variant="outlined" size="small" sx={{ mt: 1 }}>
              {`Connect ${Object.values(HOSTS)
                .map((host) => host.label)
                .join(' or ')}`}
            </Button>
          </Box>
        ) : null}
        <Box sx={{ mt: 'auto' }}>
          <OverviewFooter>
            <ReadinessLine />
          </OverviewFooter>
        </Box>
      </Box>
    </ThemeProvider>
  );
}
