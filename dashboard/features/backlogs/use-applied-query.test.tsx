import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { receive } from '../../test/environment/fake-socket';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { LiveBridgeProvider } from '../shell';
import { useAppliedQuery } from './use-applied-query';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryWrapper>
      <LiveBridgeProvider>{children}</LiveBridgeProvider>
    </QueryWrapper>
  );
}

function Held({ load }: { load: () => Promise<number> }) {
  const query = useAppliedQuery<number>({
    key: ['applied-query-spec'],
    load,
    apply: (held) => held + 1,
    heeds: (entry) => entry.backlog === 'shop',
  });
  return <p>{query.data === undefined ? 'loading' : `held ${query.data}`}</p>;
}

describe('useAppliedQuery', () => {
  it('loads once, applies the events of its backlog and ignores the others', async () => {
    const load = vi.fn().mockResolvedValue(10);
    render(<Held load={load} />, { wrapper: Wrapper });
    await screen.findByText('held 10');

    act(() => receive('backlog', { backlog: 'other' }));
    act(() => receive('backlog', { backlog: 'shop' }));

    expect(await screen.findByText('held 11')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('applies an event that came while it loads to what the load returned', async () => {
    let finish: (value: number) => void = () => undefined;
    const load = vi.fn().mockReturnValue(new Promise<number>((resolve) => (finish = resolve)));
    render(<Held load={load} />, { wrapper: Wrapper });

    act(() => receive('backlog', { backlog: 'shop' }));
    await act(async () => finish(10));

    expect(await screen.findByText('held 11')).toBeInTheDocument();
  });
});
