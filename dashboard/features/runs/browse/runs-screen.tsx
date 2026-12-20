'use client';

import type { ReactElement } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { useRunsList } from '../list-context';
import { EmptyPart } from './empty-part';
import { FilterBar } from './filter-bar';
import { Pager } from './pager';
import { PartPills } from './part-pills';
import { RunsTable } from './runs-table';
import { useRunsView } from './view-words';

/** The Runs page: every run by part, with a search, three filters, a table by day and Newer and Older. */
export function RunsScreen({ backlogs }: { backlogs: string[] }): ReactElement {
  const list = useRunsList();
  const { view, change } = useRunsView();
  const busy = list.listing || !list.loaded;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }}>
      <Typography variant="h4" component="h1">
        Runs
      </Typography>
      <PartPills part={view.part} counts={list.counts} onPick={(part) => change({ show: part })} />
      <FilterBar view={view} backlogs={backlogs} now={list.now} onChange={change} />
      {list.error ? (
        <Alert severity="error" action={<Button onClick={list.retry}>Try again</Button>}>
          {list.error}
        </Alert>
      ) : null}
      <FigureCard flush role="region" aria-label="Runs table" aria-busy={busy}>
        <RunsTable runs={list.runs} now={list.now} onOpen={list.openRun} onRemove={list.askRemove} />
        {!busy && list.runs.length === 0 ? (
          <EmptyPart view={view} otherMatches={list.otherMatches} onChange={change} />
        ) : null}
      </FigureCard>
      <Pager view={view} counts={list.counts} previous={list.previous} next={list.next} onChange={change} />
    </Box>
  );
}
