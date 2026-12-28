import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StatsPage } from '@contract/views/stats';
import { STATS_PAGE_1_DAY, STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { WorthKnowing } from './worth-knowing';

function renderWorth(page: StatsPage, overrides: Partial<Pick<StatsPage, 'busiest' | 'dearest' | 'epics'>> = {}) {
  return render(
    <WorthKnowing
      unit={page.unit}
      tasks={page.tasks}
      epics={overrides.epics ?? page.epics}
      busiest={overrides.busiest !== undefined ? overrides.busiest : page.busiest}
      dearest={overrides.dearest !== undefined ? overrides.dearest : page.dearest}
    />,
  );
}

describe('WorthKnowing', () => {
  it('shows the first-try share, the epic cost, the busiest day and the dearest epic of 30 days', () => {
    renderWorth(STATS_PAGE_30_DAYS);

    expect(screen.getByText('34%')).toBeInTheDocument();
    expect(screen.getByText('253 of 755 tasks merged at the first try.')).toBeInTheDocument();
    expect(screen.getByText('14×')).toBeInTheDocument();
    expect(screen.getByText('An epic costs about 14 tasks: $99 against $7.21 on average.')).toBeInTheDocument();
    expect(screen.getByText('$857')).toBeInTheDocument();
    expect(screen.getByText('Spent on 24 Dec, the busiest day.')).toBeInTheDocument();
    expect(screen.getByText('$537')).toBeInTheDocument();
    expect(screen.getByText(/The dearest epic: “A request/)).toHaveTextContent('19 tasks, 29 hours, 56 returns.');
  });

  it('shows the busiest hour and the dearest run of one day, with no epic cost', () => {
    renderWorth(STATS_PAGE_1_DAY);

    expect(screen.getByText('78%')).toBeInTheDocument();
    expect(screen.getByText('7 of 9 tasks merged at the first try.')).toBeInTheDocument();
    expect(screen.getByText('$27')).toBeInTheDocument();
    expect(screen.getByText('Spent between 00:00 and 01:00, the busiest hour.')).toBeInTheDocument();
    expect(screen.getByText('$8.62')).toBeInTheDocument();
    expect(screen.getByText(/The dearest run: “Checks wait less/)).toHaveTextContent('35 minutes, no returns.');
    expect(screen.queryByText(/An epic costs/)).toBeNull();
  });

  it('ends the busiest hour 23 at 00:00', () => {
    renderWorth(STATS_PAGE_1_DAY, { busiest: { key: '23', usd: 5 } });

    expect(screen.getByText('Spent between 23:00 and 00:00, the busiest hour.')).toBeInTheDocument();
  });

  it('says so when the period has nothing to show', () => {
    renderWorth(
      { ...STATS_PAGE_1_DAY, tasks: { ...STATS_PAGE_1_DAY.tasks, finished: 0 } },
      { busiest: null, dearest: null, epics: { ...STATS_PAGE_30_DAYS.epics, finished: 0 } },
    );

    expect(screen.getByText('Nothing to say about this period yet. Pick a longer one.')).toBeInTheDocument();
  });
});
