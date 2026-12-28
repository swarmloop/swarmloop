import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { STATS_PAGE_30_DAYS } from '../../../../test/fixtures/stats-page-fixtures';
import { SendsBack, type BackTab } from './sends-back';

const { back, cameBack } = STATS_PAGE_30_DAYS;

function renderSendsBack(tab: BackTab, props: Partial<Parameters<typeof SendsBack>[0]> = {}, onTab = vi.fn()) {
  render(<SendsBack back={back} cameBack={cameBack} tab={tab} onTab={onTab} {...props} />);
  return { onTab };
}

describe('SendsBack', () => {
  it('shows every check of the period, with the names the checks tab gives them', () => {
    renderSendsBack('checks');

    expect(back.checks).toHaveLength(9);
    for (const { name, count } of back.checks) {
      expect(screen.getByRole('listitem', { name: `${name}: ${count}` })).toBeInTheDocument();
    }
    expect(screen.getByText('How many returns each check caused.')).toBeInTheDocument();
  });

  it('names the check that caused most of a source, and marks a retired reviewer', () => {
    renderSendsBack('who', {
      back: {
        ...back,
        who: [
          {
            name: 'Checks',
            kind: 'check',
            retired: false,
            count: 484,
            top: { name: 'dashboard browser tests', count: 217 },
          },
          { name: 'requirements', kind: 'reviewer', retired: false, count: 321, top: null },
          { name: 'quality', kind: 'reviewer', retired: true, count: 6, top: null },
        ],
      },
    });

    expect(
      screen.getByRole('listitem', { name: 'Checks: 484, most by dashboard browser tests, 217' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Requirements reviewer: 321' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Quality reviewer (retired): 6' })).toBeInTheDocument();
    expect(screen.getByText('How many returns named each one. A return can name several.')).toBeInTheDocument();
  });

  it('says how many CI returns came after every check had passed', () => {
    renderSendsBack('ci');

    expect(screen.getByText('40 CI returns came after every check had passed.')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'server tests in random order: 102' })).toBeInTheDocument();
  });

  it('uses the singular for one CI return', () => {
    renderSendsBack('ci', { back: { ...back, ciPassedChecks: 1 } });

    expect(screen.getByText('1 CI return came after every check had passed.')).toBeInTheDocument();
  });

  it('shows how many runs came back, one column each', () => {
    renderSendsBack('who');

    expect(screen.getByText('How many times a run came back')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'never: 133' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'once: 105' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: '2 times: 35' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: '3 times: 22' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: '4+ times: 67' })).toBeInTheDocument();
  });

  it('says no run started when every count of the columns is 0', () => {
    renderSendsBack('who', { cameBack: [0, 0, 0, 0, 0] });

    expect(screen.getByText('No run started in this period.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: 'never: 0' })).not.toBeInTheDocument();
  });

  it('calls onTab with the tab that was clicked', async () => {
    const { onTab } = renderSendsBack('who');

    await userEvent.setup({ delay: null }).click(screen.getByRole('button', { name: 'Checks' }));

    expect(onTab).toHaveBeenCalledWith('checks');
  });
});
