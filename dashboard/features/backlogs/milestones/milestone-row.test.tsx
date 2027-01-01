import { act, render, screen } from '@testing-library/react';
import type { BacklogFigures } from '@contract/backlog/figures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MilestoneProgress } from '../../../components/ui/milestone/progress';
import { backlogFiguresView } from '../../../test/fixtures/backlog-figures-fixtures';
import { MilestoneRow } from './milestone-row';

const [working] = backlogFiguresView().backlogs as [BacklogFigures];
const active = working.scope.milestones.find(
  (pick) => pick.status === 'active',
) as BacklogFigures['scope']['milestones'][number];
const queued = working.scope.milestones.find((pick) => pick.status === 'queued') ?? {
  ...active,
  number: 4,
  status: 'queued' as const,
};
const proposed = working.proposed[0];

function row(pick = active, selected = false, paused = false) {
  return render(
    <MilestoneRow pick={pick} backlog="inshop crm" paused={paused} selected={selected} onPick={() => undefined} />,
  );
}

describe('MilestoneRow', () => {
  const NOW = Date.parse(active.block.time.startedAt as string) + 3_600_000;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('names the milestone and shows merged of total at the right, in mono', () => {
    row();

    expect(screen.getByText(`M${active.number} · ${active.title}`)).toBeInTheDocument();
    const figure = screen.getByText(`${active.block.tasks.merged}/${active.block.tasks.total}`);
    expect(figure).toHaveStyle({ fontFamily: 'var(--font-mono)' });
  });

  it('draws the In progress icon, the money in the money colour with the time left, and the bar for the active milestone', () => {
    const left = structuredClone(active);
    left.block.time.endAt = new Date(NOW + 7_200_000).toISOString();
    left.block.money.total.usd = 12.5;
    row(left);

    expect(screen.getByRole('img', { name: 'In progress' })).toBeInTheDocument();
    expect(screen.getByText('$12.50')).toHaveStyle({ fontFamily: 'var(--font-mono)', color: 'rgb(156, 39, 176)' });
    expect(screen.getByText('$12.50').parentElement).toHaveTextContent('$12.50 · about 2 h 0 min left');
    expect(screen.getByRole('img', { name: new RegExp(`^Milestone ${active.number}: merged`) })).toBeInTheDocument();
  });

  it('says the running count when no time left is known', () => {
    const noTime = structuredClone(active);
    Object.assign(noTime.block.time, { endAt: null, leftMs: null, percentOfTime: null });
    noTime.block.tasks.running = 3;
    row(noTime);

    expect(screen.getByText(/· 3 running$/)).toBeInTheDocument();
  });

  it('draws each segment of the bar with the server count', () => {
    const counted = structuredClone(active);
    Object.assign(counted.block.tasks, { merged: 4, running: 2, waiting: 3 });
    row(counted);

    expect(
      screen.getByRole('img', { name: `Milestone ${active.number}: merged 4, running 2, waiting 3` }),
    ).toBeInTheDocument();
  });

  it('says not started and draws no bar or merged-of-total figure for a queued or a proposed milestone', () => {
    const { unmount } = row(queued);
    expect(screen.queryByText(`${queued.block.tasks.merged}/${queued.block.tasks.total}`)).not.toBeInTheDocument();
    expect(screen.getByText('not started')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Not started' })).toBeInTheDocument();
    expect(screen.queryByTestId('segments-track')).not.toBeInTheDocument();
    unmount();

    row(proposed);
    expect(screen.getByText('not started')).toBeInTheDocument();
    expect(screen.queryByTestId('segments-track')).not.toBeInTheDocument();
  });

  it('links to the backlog on its milestone word and marks the selected row', () => {
    const { unmount } = row(active, true);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', `/backlogs/inshop%20crm?milestone=${active.number}`);
    expect(link).toHaveAttribute('aria-current', 'page');
    unmount();

    row(active, false);
    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
  });

  describe('with the milestone card', () => {
    const started = (status: 'queued' | 'proposed') => ({ ...active, number: 5, status });
    const finished = {
      ...active,
      number: 0,
      status: 'accepted' as const,
      block: { ...active.block, time: { ...active.block.time, finished: true } },
    };
    const unstarted = { ...proposed, block: { ...proposed.block, time: { ...proposed.block.time, startedAt: null } } };

    const cardWord = (pick: typeof active, paused: boolean) => {
      const { unmount } = render(
        <MilestoneProgress block={pick.block} status={pick.status} mergeMode="green" paused={paused} />,
      );
      const word = screen.getByRole('heading', { level: 2 }).textContent;
      unmount();
      return word;
    };

    it('gives a paused backlog the same word on the row and the card for each milestone, and nothing reads as working', () => {
      const picks = [active, finished, unstarted, started('queued')];
      const words = picks.map((pick) => {
        const { unmount } = row(pick, false, true);
        const icon = screen.getAllByRole('img')[0].getAttribute('aria-label');
        unmount();
        return [icon, cardWord(pick, true)];
      });
      expect(words).toEqual([
        ['Paused', 'Paused'],
        ['Done', 'Done'],
        ['Not started', 'Not started'],
        ['Paused', 'Paused'],
      ]);
      expect(screen.queryByRole('img', { name: 'Working' })).not.toBeInTheDocument();
    });

    it('says In progress outside a pause, and the started queued milestone too', () => {
      const { unmount } = row(started('queued'));
      expect(screen.getByRole('img', { name: 'In progress' })).toBeInTheDocument();
      expect(screen.getByText('in progress')).toBeInTheDocument();
      unmount();
      row(unstarted);
      expect(screen.getByRole('img', { name: 'Not started' })).toBeInTheDocument();
    });

    it('shows the same time left on the row, the card and the All milestones card as the clock moves on, and still when paused', () => {
      const leftOf = (paused: boolean): string[] => {
        const words = (element: HTMLElement) => /about (.+?) left/.exec(element.textContent ?? '')?.[1] ?? '';
        const asRow = row(active, false, paused);
        const inRow = words(asRow.container);
        asRow.unmount();
        const asCard = render(
          <MilestoneProgress block={active.block} status={active.status} mergeMode="green" paused={paused} />,
        );
        const inCard = words(asCard.container);
        asCard.unmount();
        const asAll = render(<MilestoneProgress block={active.block} mergeMode="green" paused={paused} />);
        const inAll = words(asAll.container);
        asAll.unmount();
        return [inRow, inCard, inAll];
      };

      const before = leftOf(false);
      expect(new Set(before).size).toBe(1);
      act(() => void vi.advanceTimersByTime(10 * 60_000));
      const after = leftOf(false);
      expect(new Set(after).size).toBe(1);
      expect(after[0]).not.toBe(before[0]);

      const still = leftOf(true);
      expect(new Set(still).size).toBe(1);
      act(() => void vi.advanceTimersByTime(10 * 60_000));
      expect(leftOf(true)).toEqual(still);
    });
  });
});
