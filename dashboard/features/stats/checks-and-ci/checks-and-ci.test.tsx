import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { receive } from '../../../test/environment/fake-socket';
import { checksView } from '../../../test/fixtures/checks-fixtures';
import { LiveBridgeProvider } from '../../shell';
import { ChecksAndCi } from './checks-and-ci';

vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

const tz = new Date().getTimezoneOffset();

function page(backlog: string | null) {
  return render(
    <LiveBridgeProvider>
      <ChecksAndCi backlog={backlog} />
    </LiveBridgeProvider>,
  );
}

beforeEach(() => {
  window.history.pushState(null, '', '/stats/checks?in=swarmloop');
});

describe('ChecksAndCi', () => {
  it('says to choose a backlog when none is chosen', () => {
    page(null);

    expect(screen.getByText('Choose a backlog in the header to see its checks and CI.')).toBeInTheDocument();
  });

  it('draws nothing before the answer, then the four cards from the watched view', () => {
    page('swarmloop');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();

    act(() => receive('checks', { backlog: 'swarmloop', tz, part: { view: checksView() } }));

    for (const name of ['Time in checks and CI', 'Tunings', 'Checks', 'CI jobs']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument();
    }
  });

  it('ignores a message for another backlog', () => {
    page('swarmloop');

    act(() => receive('checks', { backlog: 'billing', tz, part: { view: checksView() } }));

    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('says there are no finished runs when none finished in the last 7 days', () => {
    page('swarmloop');
    const empty = checksView();

    act(() =>
      receive('checks', {
        backlog: 'swarmloop',
        tz,
        part: { view: { ...empty, time: { ...empty.time, week: { ...empty.time.week, runs: 0 } } } },
      }),
    );

    expect(
      screen.getByText('No finished runs in the last 7 days. The figures fill in when a run of this backlog finishes.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});
