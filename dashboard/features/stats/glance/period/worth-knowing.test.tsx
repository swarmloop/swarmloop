import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { overviewView } from '../../../../test/fixtures/overview-fixtures';
import { WorthKnowing } from './worth-knowing';

describe('WorthKnowing', () => {
  it('says the three facts in sentences', () => {
    render(<WorthKnowing facts={overviewView().facts} />);
    expect(screen.getByText('5 of 22 tasks merged on the first try, against 1 in 4 of all time.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'An epic costs about 6 tasks: $17.50 against $2.90, and takes 6h 00m against 40m 0s (median times).',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The priciest epic of all time is Move to the new payment provider (shop-2): $58.70 for 11 tasks over 31 hours, with 17 returns.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves out the facts that have no value yet', () => {
    const facts = { ...overviewView().facts, epicInTasks: null, priciestEpic: null };
    facts.firstTry = { merged: 0, firstTry: 0, allTimeOneIn: null };
    render(<WorthKnowing facts={facts} />);
    expect(screen.getAllByText(/./).filter((el) => el.tagName === 'P')).toHaveLength(1);
    expect(screen.getByText('0 of 0 tasks merged on the first try.')).toBeInTheDocument();
  });

  it('shows placeholders while the data comes', () => {
    render(<WorthKnowing facts={undefined} />);
    expect(screen.getAllByTestId('worth-knowing-placeholder')).toHaveLength(3);
  });
});
