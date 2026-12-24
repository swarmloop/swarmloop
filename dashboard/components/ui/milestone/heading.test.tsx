import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewMilestonePick, OverviewScope } from '@contract/api';
import { overviewScopes } from '../../../test/fixtures/overview-scopes';
import { MilestoneHeading } from './heading';

const [inshop] = overviewScopes();
const chipsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.MuiChip-root')).map((chip) => chip.textContent);

function heading(
  scope: OverviewScope = inshop,
  pick: OverviewMilestonePick | null = scope.milestones[1],
  onSelect = vi.fn(),
) {
  return render(<MilestoneHeading scope={scope} pick={pick} onSelect={onSelect} />);
}

describe('MilestoneHeading', () => {
  beforeEach(() => {
    // The fixture's last merge was 2 h 33 min before this instant.
    vi.useFakeTimers({ now: Date.parse('2026-01-07T12:00:00.000Z'), toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('draws the milestone pills with All milestones, and a pill calls the setter', async () => {
    const onSelect = vi.fn();
    heading(inshop, inshop.milestones[1], onSelect);
    expect(screen.getByRole('button', { name: 'All milestones' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'M2 · not started' }));
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('shows the title and goal word for word, the goal clamped to two lines', () => {
    heading();
    expect(screen.getByRole('heading', { level: 1, name: 'Sales pipeline' })).toBeInTheDocument();
    expect(screen.getByText('Move the deals to the new CRM.')).toHaveStyle({ '-webkit-line-clamp': '2' });
  });

  it('names the backlog for All milestones, with no goal', () => {
    heading(inshop, null);
    expect(screen.getByRole('heading', { level: 1, name: 'inshop-crm-legacy-rewrite' })).toBeInTheDocument();
    expect(screen.queryByText('Move the deals to the new CRM.')).not.toBeInTheDocument();
  });

  it('shows moving, last merge and main green, with the figures bold', () => {
    const { container } = heading();
    expect(chipsOf(container)).toEqual([
      'All moving · nothing waits for you',
      'last merge 2 h 33 min ago',
      'main green',
    ]);
    expect(screen.getByText('2 h 33 min').tagName).toBe('STRONG');
  });

  it('shows what waits, no merge and red repositories', () => {
    const scope: OverviewScope = {
      ...inshop,
      state: { kind: 'waits', count: 3 },
      lastMergeAt: null,
      sinceMergeMs: null,
      main: { repositories: 4, red: ['api', 'web'], green: 2, unchecked: 0 },
    };
    const { container } = heading(scope);
    expect(chipsOf(container)).toEqual(['3 waits for you', 'no merge yet', 'main red in api, web']);
  });

  it('draws the main chip dot neutral when no main is checked, apart from green and red', () => {
    const dotOf = (main: OverviewScope['main']): string => {
      const { container, unmount } = heading({ ...inshop, main });
      const chip = Array.from(container.querySelectorAll('.MuiChip-root')).at(-1) as HTMLElement;
      const color = getComputedStyle(chip.querySelector('span[aria-hidden]') as HTMLElement).backgroundColor;
      unmount();
      return color;
    };
    const unchecked = dotOf({ repositories: 4, red: [], green: 0, unchecked: 4 });
    expect(unchecked).not.toBe(dotOf({ repositories: 4, red: [], green: 4, unchecked: 0 }));
    expect(unchecked).not.toBe(dotOf({ repositories: 4, red: ['api'], green: 3, unchecked: 0 }));
  });

  it('names Backlog items with its one line, and no goal, while the items pill is picked', () => {
    render(
      <MilestoneHeading
        scope={inshop}
        pick={null}
        onSelect={vi.fn()}
        items={{ count: 2, selected: true, onSelect: vi.fn() }}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Backlog items' })).toBeInTheDocument();
    expect(
      screen.getByText('Tasks with no milestone. They start only when you start them or move them into a milestone.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Move the deals to the new CRM.')).not.toBeInTheDocument();
  });

  it('shows Blocked with why and main not checked yet', () => {
    const scope: OverviewScope = {
      ...inshop,
      state: { kind: 'blocked', why: 'Docker is not reachable' },
      main: { repositories: 4, red: [], green: 0, unchecked: 4 },
    };
    const { container } = heading(scope);
    expect(chipsOf(container)).toEqual([
      'Blocked · Docker is not reachable',
      'last merge 2 h 33 min ago',
      'main not checked yet',
    ]);
  });
});
