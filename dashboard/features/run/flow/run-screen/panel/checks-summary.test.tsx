import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CheckCommandView } from '@contract/api';
import { ChecksSummary } from './checks-summary';

const NOW = Date.parse('2026-01-01T00:10:00.000Z');

function command(index: number, status: CheckCommandView['status'], at?: [string, string | null]): CheckCommandView {
  return {
    attempt: 'att-1',
    index,
    repo: 'api',
    command: `cmd ${index}`,
    name: null,
    status,
    startedAt: at?.[0] ?? null,
    endedAt: at?.[1] ?? null,
    exitCode: null,
  };
}

const ran = (index: number, status: CheckCommandView['status'], from: string, to: string | null) =>
  command(index, status, [`2026-01-01T00:${from}.000Z`, to ? `2026-01-01T00:${to}.000Z` : null]);

function card() {
  return within(screen.getByLabelText('Checks summary'));
}

describe('ChecksSummary', () => {
  it('says all checks passed with the counts, the caption of the skipped ones, the time in line and the time they ran', () => {
    const commands = [ran(0, 'passed', '00:00', '02:24'), ran(1, 'passed', '00:00', '00:05'), command(2, 'skipped')];
    render(<ChecksSummary commands={commands} preparedMs={10_260_000} now={NOW} />);

    expect(card().getByText('All checks passed')).toBeInTheDocument();
    expect(card().getByText('Passed').nextSibling).toHaveTextContent('2');
    expect(card().getByText('Skipped').nextSibling).toHaveTextContent('1');
    expect(card().getByText('no change in their paths')).toBeInTheDocument();
    expect(card().getByText('2h 51m')).toBeInTheDocument();
    expect(card().getByText('for a check place, then ran 2m 24s')).toBeInTheDocument();
    expect(card().queryByText('Failed')).toBeNull();
    expect(screen.getByRole('img', { name: 'Checks: passed 2, failed 0, running 0, skipped 1' })).toBeInTheDocument();
  });

  it('says how many checks failed and shows the failed count', () => {
    const commands = [ran(0, 'passed', '00:00', '00:05'), ran(1, 'failed', '00:00', '00:07'), command(2, 'skipped')];
    render(<ChecksSummary commands={commands} preparedMs={null} now={NOW} />);

    expect(card().getByText('1 of 2 checks failed')).toBeInTheDocument();
    expect(card().getByText('Failed').nextSibling).toHaveTextContent('1');
    expect(card().queryByText('In line')).toBeNull();
  });

  it('draws no passed part when every check was skipped', () => {
    render(<ChecksSummary commands={[command(0, 'skipped'), command(1, 'skipped')]} preparedMs={5_000} now={NOW} />);

    expect(card().getByText('No check ran')).toBeInTheDocument();
    expect(card().getByText('for a check place')).toBeInTheDocument();
    expect(screen.getAllByTestId('segment').map((part) => part.getAttribute('data-key'))).toEqual(['skipped']);
  });

  it('says it waits for a check place while no command runs and one is queued, and counts up while one runs', () => {
    const { rerender } = render(<ChecksSummary commands={[command(0, 'waiting')]} preparedMs={1_000} now={NOW} />);

    expect(card().getByText('The checks wait for a free check slot')).toBeInTheDocument();
    expect(card().queryByText('no change in their paths')).toBeNull();

    rerender(<ChecksSummary commands={[ran(0, 'running', '08:00', null)]} preparedMs={1_000} now={NOW} />);

    expect(card().getByText('0 of 1 checks passed so far')).toBeInTheDocument();
    expect(card().getByText('for a check place, then ran 2m 0s')).toBeInTheDocument();
  });

  it('shows nothing for an attempt with no commands', () => {
    const { container } = render(<ChecksSummary commands={[]} preparedMs={null} now={NOW} />);

    expect(container).toBeEmptyDOMElement();
  });
});
