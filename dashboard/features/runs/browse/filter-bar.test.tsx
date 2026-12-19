import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FilterBar } from './filter-bar';
import { readView } from './view-words';

/** Local noon on 12 Nov 2026. */
const NOW = new Date(2026, 10, 12, 12).getTime();

function bar(search = '') {
  const onChange = vi.fn();
  const view = readView(new URLSearchParams(search));
  render(<FilterBar view={view} backlogs={['swarmloop', 'shop']} now={NOW} onChange={onChange} />);
  return onChange;
}

async function choose(label: string, option: string) {
  await userEvent.click(screen.getByRole('combobox', { name: label }));
  await userEvent.click(screen.getByRole('option', { name: option }));
}

describe('FilterBar search', () => {
  it('commits on Enter', async () => {
    const onChange = bar();
    fireEvent.change(screen.getByLabelText('Title, key or task'), { target: { value: 'login' } });
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText('Title, key or task'), '{Enter}');

    expect(onChange).toHaveBeenCalledWith({ filter: 'login' });
  });

  it('commits on blur, and an emptied field removes the word', async () => {
    const onChange = bar('filter=login');
    expect(screen.getByLabelText('Title, key or task')).toHaveValue('login');

    fireEvent.change(screen.getByLabelText('Title, key or task'), { target: { value: '' } });
    fireEvent.blur(screen.getByLabelText('Title, key or task'));

    expect(onChange).toHaveBeenCalledWith({ filter: null });
  });
});

describe('FilterBar filters', () => {
  it('reads each closed filter as its label and its chosen value', () => {
    bar();
    expect(screen.getByRole('combobox', { name: 'Backlog' })).toHaveTextContent('Backlog All');
    expect(screen.getByRole('combobox', { name: 'Outcome' })).toHaveTextContent('Outcome Any');
    expect(screen.getByRole('combobox', { name: 'Ended' })).toHaveTextContent('Ended Any time');
    expect(screen.getByPlaceholderText('Title, key or task')).toBeInTheDocument();
  });

  it('sets a gap between the label and the chosen value of a closed filter', () => {
    bar();
    expect(getComputedStyle(within(screen.getByRole('combobox', { name: 'Backlog' })).getByTestId('filter-face')).columnGap).toBe(
      '8px',
    );
  });

  it('reads a chosen backlog and outcome after their labels', () => {
    bar('backlog=shop&outcome=failed');
    expect(screen.getByRole('combobox', { name: 'Backlog' })).toHaveTextContent('Backlog shop');
    expect(screen.getByRole('combobox', { name: 'Outcome' })).toHaveTextContent('Outcome failed');
  });

  it('writes one backlog, and All removes it', async () => {
    const onChange = bar('backlog=shop');
    await choose('Backlog', 'swarmloop');
    expect(onChange).toHaveBeenLastCalledWith({ backlog: 'swarmloop' });

    await choose('Backlog', 'All');
    expect(onChange).toHaveBeenLastCalledWith({ backlog: null });
  });

  it('offers Any and the four outcomes', async () => {
    const onChange = bar();
    await userEvent.click(screen.getByRole('combobox', { name: 'Outcome' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Any',
      'merged',
      'closed',
      'skipped',
      'failed',
    ]);

    await userEvent.click(screen.getByRole('option', { name: 'skipped' }));
    expect(onChange).toHaveBeenLastCalledWith({ outcome: 'skipped' });
  });

  it('writes the presets as local days from the start of the preset, and Any time removes the word', async () => {
    const onChange = bar('ended=2026-11-12..');
    expect(screen.getByRole('combobox', { name: 'Ended' })).toHaveTextContent('Today');

    await choose('Ended', 'Last 7 days');
    expect(onChange).toHaveBeenLastCalledWith({ ended: '2026-11-06..' });

    await choose('Ended', 'Last 30 days');
    expect(onChange).toHaveBeenLastCalledWith({ ended: '2026-10-14..' });

    await choose('Ended', 'Any time');
    expect(onChange).toHaveBeenLastCalledWith({ ended: null });
  });

  it('shows two date fields for a range and writes each side', async () => {
    const onChange = bar('ended=2026-03-01..2026-03-05');
    expect(screen.getByRole('combobox', { name: 'Ended' })).toHaveTextContent('A range');
    expect(screen.getByLabelText('Ended from')).toHaveValue('2026-03-01');

    fireEvent.change(screen.getByLabelText('Ended from'), { target: { value: '2026-03-02' } });
    expect(onChange).toHaveBeenLastCalledWith({ ended: '2026-03-02..2026-03-05' });

    fireEvent.change(screen.getByLabelText('Ended to'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ ended: '2026-03-01..' });
  });

  it('opens the range fields when A range is chosen with no range yet', async () => {
    bar();
    expect(screen.queryByLabelText('Ended from')).not.toBeInTheDocument();

    await choose('Ended', 'A range');

    expect(screen.getByLabelText('Ended from')).toBeInTheDocument();
    expect(screen.getByLabelText('Ended to')).toBeInTheDocument();
  });
});
