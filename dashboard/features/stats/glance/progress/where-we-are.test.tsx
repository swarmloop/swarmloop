import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { WhereWeAre } from './where-we-are';

describe('WhereWeAre', () => {
  it('shows each milestone with its percent, merged tasks, counts, cost and next tasks', () => {
    render(<WhereWeAre milestones={overviewView().milestones} />);
    const shop = screen.getByText('shop · Checkout').parentElement as HTMLElement;
    expect(within(shop).getByText('56%')).toBeInTheDocument();
    expect(within(shop).getByText(/9 of 16 tasks merged/)).toBeInTheDocument();
    expect(
      within(shop).getByRole('img', { name: '9 of 16 tasks merged: done 9, running 2, waiting 4, blocked 1' }),
    ).toBeInTheDocument();
    expect(within(shop).getByText('2 running · 4 waiting')).toBeInTheDocument();
    expect(within(shop).getByText('1 task is blocked')).toBeInTheDocument();
    expect(within(shop).getByText(/Spent on Checkout/)).toHaveTextContent('Spent on Checkout $61.40');
    expect(within(shop).getByText('Up next: shop-12, shop-13')).toBeInTheDocument();
    const docs = screen.getByText('docs · Guides').parentElement as HTMLElement;
    expect(within(docs).queryByText(/blocked/)).toBeNull();
    expect(within(docs).getByText('Up next: docs-4')).toBeInTheDocument();
  });

  it('draws one bar per milestone, not a mark per task', () => {
    render(<WhereWeAre milestones={overviewView().milestones.map((m) => ({ ...m, total: 250 }))} />);
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });

  it('says so when no milestone is active', () => {
    render(<WhereWeAre milestones={[]} />);
    expect(screen.getByText('Nothing in progress')).toBeInTheDocument();
  });

  it('shows placeholders while the data comes', () => {
    render(<WhereWeAre milestones={undefined} />);
    expect(screen.getAllByTestId('where-we-are-placeholder')).toHaveLength(2);
  });
});
