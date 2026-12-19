import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { receive } from '../../test/environment/fake-socket';
import { PauseBanner } from './pause-banner';
import { LiveBridgeProvider } from './use-live-bridge';

vi.mock('../../lib/live', async () => (await import('../../test/environment/fake-socket')).fakeLive());

const SENTENCE = 'The server is about to restart; this step starts right after it.';

describe('PauseBanner', () => {
  it('shows nothing while the server is not paused', () => {
    render(<PauseBanner />, { wrapper: LiveBridgeProvider });
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('shows the sentence once while the server is paused', () => {
    render(<PauseBanner />, { wrapper: LiveBridgeProvider });
    act(() => receive('server', { part: { view: { paused: true } } }));
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });
});
