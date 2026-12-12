'use client';

import Box from '@mui/material/Box';
import { type Theme, ThemeProvider, createTheme } from '@mui/material/styles';
import { ReadinessLine } from '../../readiness';
import { usePhone } from '../../../lib/appearance/use-phone';
import { OverviewFooter } from './footer';
import { OverviewHeader } from './header';
import { useOverviewRange } from './range';
import { useOverview } from './use-overview';
import { DoneLately } from './sections/done-lately';
import { NeedsYou } from './sections/needs-you';
import { WhereWeAre } from './progress/where-we-are';
import { RunningNow } from './progress/running-now';
import { PeriodChart } from './period/chart';
import { Units } from './period/units';
import { SendsBack } from './period/sends-back';
import { Money } from './period/money';
import { WorthKnowing } from './period/worth-knowing';

/** The parts of the section and how many of the six columns each takes at 1440 px: the rows are 2+4, 4+2, 3+3 and 4+2. */
const SPANS = { where: 2, running: 4, period: 4, units: 2, sends: 3, money: 3, done: 4, worth: 2 } as const;

const BODY = '0.875rem';

/** The section reads in three sizes: the figure (40 px), body and caption, so the default text and the small buttons are body. */
const pageTheme = (outer: Theme): Theme =>
  createTheme(outer, {
    typography: { body1: { fontSize: BODY } },
    components: {
      MuiButton: { styleOverrides: { sizeSmall: { fontSize: BODY } } },
      MuiToggleButton: { styleOverrides: { sizeSmall: { fontSize: BODY } } },
    },
  });

/** At a glance: the header with its range, what needs a person, the eight parts and the readiness line; `children` sit above the footer. */
export function AtAGlance({ children }: { children?: React.ReactNode }): React.ReactElement {
  const phone = usePhone();
  const [range, setRange] = useOverviewRange();
  const view = useOverview(range);
  const part = (span: number, content: React.ReactElement): React.ReactElement => (
    <Box sx={{ gridColumn: phone ? 'auto' : `span ${span}`, minWidth: 0 }}>{content}</Box>
  );

  return (
    <ThemeProvider theme={pageTheme}>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, flexGrow: 1, typography: 'body2' }}>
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
        {children}
        <Box sx={{ mt: 'auto' }}>
          <OverviewFooter>
            <ReadinessLine />
          </OverviewFooter>
        </Box>
      </Box>
    </ThemeProvider>
  );
}
