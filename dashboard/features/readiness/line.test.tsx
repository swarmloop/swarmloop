import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReadinessItem } from '@contract/views/readiness';
import { getReadiness } from '../../lib/endpoints/endpoints';
import { LiveBridgeProvider } from '../shell';
import { QueryWrapper } from '../../test/render/query-wrapper';
import { ReadinessLine } from './line';
import { ReadinessProvider, useReadiness } from './use-readiness';

vi.mock('../../lib/endpoints/endpoints', () => ({ getReadiness: vi.fn() }));
vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const CHANGED_AT = '2026-01-01T00:00:00.000Z';

/** Says when the report was applied, so a test asserts what the line drew after that and not while it loads. */
function Loaded(): ReactElement | null {
  return useReadiness().loading ? null : <span>report applied</span>;
}

function renderLine(): HTMLElement {
  return render(
    <LiveBridgeProvider>
      <ReadinessProvider>
        <ReadinessLine />
        <Loaded />
      </ReadinessProvider>
    </LiveBridgeProvider>,
    { wrapper: QueryWrapper },
  ).container;
}

function item(status: ReadinessItem['status'], line: string): ReadinessItem {
  return { id: 'docker', status, line, short: 'running', action: 'start Docker' };
}

describe('ReadinessLine', () => {
  it('draws nothing while the report loads', () => {
    vi.mocked(getReadiness).mockReturnValue(new Promise(() => undefined));
    expect(renderLine()).toBeEmptyDOMElement();
  });

  it('draws nothing once the report is applied and every item is ok', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('ok', 'docker answers')], changedAt: CHANGED_AT });
    const container = renderLine();
    await screen.findByText('report applied');
    expect(container.children).toHaveLength(1);
  });

  it('shows the panel when a check fails', async () => {
    vi.mocked(getReadiness).mockResolvedValue({
      items: [item('ok', 'docker answers'), item('fail', 'docker is not running')],
      changedAt: CHANGED_AT,
    });
    renderLine();
    expect(await screen.findByText(/docker is not running/)).toHaveTextContent('start Docker');
    expect(screen.queryByText('Everything is ready')).not.toBeInTheDocument();
  });

  it('shows the panel when a check warns', async () => {
    vi.mocked(getReadiness).mockResolvedValue({ items: [item('warn', 'docker is slow')], changedAt: CHANGED_AT });
    renderLine();
    expect(await screen.findByText(/docker is slow/)).toBeInTheDocument();
    expect(screen.queryByText('Everything is ready')).not.toBeInTheDocument();
  });

  it('shows the panel with the reason when the report cannot be read', async () => {
    vi.mocked(getReadiness).mockRejectedValue(new Error('boom'));
    renderLine();
    expect(await screen.findByText(/boom/)).toBeInTheDocument();
    expect(screen.queryByText('Everything is ready')).not.toBeInTheDocument();
  });
});
