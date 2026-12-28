'use client';

import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import { useLiveActions, useLiveBridge } from '../../shell';
import { useViewUrl } from '../../../lib/view-url';
import { Placeholders } from '../section-state';
import { AllRuns, type Order, type Sort } from './all-runs';
import { RunsCard } from './breakdowns/runs-card';
import { Money, type Spend } from './breakdowns/money';
import { SendsBack, type BackTab } from './breakdowns/sends-back';
import { TasksAndEpics } from './breakdowns/tasks-and-epics';
import { FigureChart } from './figures/figure-chart';
import { Figures } from './figures/figures';
import { RangeBar } from './figures/range-bar';
import { WorthKnowing } from './figures/worth-knowing';
import { useRows, type RowsState } from './use-rows';
import { pickedOf, statsChoicesOf, type StatsChoices } from './words';
import type { StatsFigure, StatsPage, StatsRangeWord } from '@contract/views/stats';

/** Minutes this browser is behind UTC now, as the server wants them for local days and hours. */
function localOffset(): number {
  return new Date(Date.now()).getTimezoneOffset();
}

/** The hash of the address, read again whenever the page changes; a `pushState` of the page drops it. */
function useHash(): string {
  return useSyncExternalStore(
    (listen) => {
      window.addEventListener('hashchange', listen);
      return () => window.removeEventListener('hashchange', listen);
    },
    () => window.location.hash,
    () => '',
  );
}

/**
 * The Statistics of the period the URL names: the range, the seven figures with the period before, the large chart, the
 * breakdowns, Worth knowing and All runs. The page watches the live socket for its range; a choice is a history entry.
 */
export function StatsOverview(): ReactElement {
  const { watchStats, unwatchStats } = useLiveActions();
  const live = useLiveBridge((snapshot) => snapshot.stats);
  const failed = useLiveBridge((snapshot) => snapshot.statsFailed);
  const { words, go } = useViewUrl();
  const choices = statsChoicesOf(words, useHash());
  const { range, figure, spend, back, sort, order } = choices;
  const picked = pickedOf(choices);
  const tz = localOffset();
  const page = live !== null && live.range === range ? live : null;
  const [all, setAll] = useState(false);
  const rows = useRows(page, tz, {
    sort,
    order,
    all,
    bucket: picked?.key,
    unit: picked?.unit,
  });

  // The watch ends with the section: the server answers no Stats to a client that shows none.
  useEffect(() => {
    watchStats(range, tz);
    return unwatchStats;
  }, [watchStats, unwatchStats, range, tz]);

  /** One history entry for a choice; the figure word stays, so the choice outlives the hash, unless the figure is Spent. */
  const write = (change: Record<string, string | null>): void =>
    go({ words: { figure: figure === 'spent' ? null : figure, ...change } });

  const onRange = (next: StatsRangeWord): void => write({ range: next, at: null });
  const onFigure = (next: StatsFigure): void => go({ words: { figure: next, at: null } });
  const onPick = (key: string | null): void => write({ at: key });
  const onSpend = (next: Spend): void => write({ spend: next });
  const onTab = (next: BackTab): void => write({ back: next });
  const onSort = (nextSort: Sort, nextOrder: Order): void =>
    write({ sort: nextSort, order: nextOrder === 'asc' ? 'asc' : null });

  return (
    <Box
      component="section"
      id="statistics"
      aria-label="Statistics"
      sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
    >
      {failed !== null ? (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" size="small" onClick={() => watchStats(range, tz)}>
              Retry
            </Button>
          }
        >
          Statistics are not available: {failed}
        </Alert>
      ) : null}
      {page === null ? (
        failed === null ? (
          <Placeholders count={4} height={112} testId="stats-skeleton" grid />
        ) : null
      ) : (
        <Page
          page={page}
          choices={choices}
          picked={picked}
          all={all}
          rows={rows}
          onRange={onRange}
          onFigure={onFigure}
          onPick={onPick}
          onSpend={onSpend}
          onTab={onTab}
          onSort={onSort}
          onShowAll={setAll}
          onClearPick={() => write({ at: null })}
          spend={spend}
          tab={back}
        />
      )}
    </Box>
  );
}

interface PageProps {
  page: StatsPage;
  choices: StatsChoices;
  picked: { key: string; unit: 'tasks' | 'epics' } | null;
  all: boolean;
  rows: RowsState;
  spend: Spend;
  tab: BackTab;
  onRange: (range: StatsRangeWord) => void;
  onFigure: (figure: StatsFigure) => void;
  onPick: (key: string | null) => void;
  onSpend: (spend: Spend) => void;
  onTab: (tab: BackTab) => void;
  onSort: (sort: Sort, order: Order) => void;
  onShowAll: (all: boolean) => void;
  onClearPick: () => void;
}

/** The page's parts in the order of the approved pictures. */
function Page({ page, choices, picked, all, rows, spend, tab, ...on }: PageProps): ReactElement {
  return (
    <>
      <RangeBar range={choices.range} from={page.from} to={page.to} compared={page.compared} onRange={on.onRange} />
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Figures
          figures={page.figures}
          buckets={page.buckets}
          range={choices.range}
          compared={page.compared}
          selected={choices.figure}
          onSelect={on.onFigure}
        />
        <Box sx={{ p: { xs: 2, md: 2.5 } }}>
          <FigureChart
            figure={choices.figure}
            buckets={page.buckets}
            unit={page.unit}
            value={page.figures[choices.figure].value}
            selected={picked?.key ?? null}
            onSelect={on.onPick}
          />
        </Box>
      </Paper>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
        <TasksAndEpics tasks={page.tasks} epics={page.epics} />
        <RunsCard runs={page.runs} />
      </Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
        <Money money={page.money} spend={spend} onSpend={on.onSpend} />
        <SendsBack back={page.back} cameBack={page.cameBack} tab={tab} onTab={on.onTab} />
      </Box>
      <WorthKnowing
        unit={page.unit}
        tasks={page.tasks}
        epics={page.epics}
        busiest={page.busiest}
        dearest={page.dearest}
      />
      {rows.failed !== null ? (
        <Alert
          severity="warning"
          action={
            <Button color="inherit" size="small" onClick={rows.retry}>
              Retry
            </Button>
          }
        >
          The runs could not be read: {rows.failed}
        </Alert>
      ) : rows.rows === null ? (
        <Placeholders count={3} height={40} testId="stats-rows-skeleton" grid={false} />
      ) : (
        <AllRuns
          rows={rows.rows}
          unit={page.unit}
          sort={choices.sort}
          order={choices.order}
          all={all}
          picked={picked}
          onSort={on.onSort}
          onShowAll={on.onShowAll}
          onBack={on.onClearPick}
        />
      )}
    </>
  );
}
