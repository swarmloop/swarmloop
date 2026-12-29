import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRouter } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBacklogFigures } from '../../../lib/endpoints/backlog-endpoints';
import { backlogFiguresFor } from '../../../test/fixtures/backlog-figures-fixtures';
import { QueryWrapper } from '../../../test/render/query-wrapper';
import { mediaWidth } from '../../../test/environment/viewport';
import { LiveBridgeProvider, SidePanelHost, SidePanelProvider, SidePanelSlot, usePanelPage, useSidePanel } from '..';
import { usePageState } from './use-side-panel';

vi.mock('../../../lib/endpoints/backlog-endpoints', () => ({ getBacklogFigures: vi.fn() }));
vi.mock('../../../lib/live', async () => (await import('../../../test/environment/fake-socket')).fakeLive());

beforeEach(() => {
  window.sessionStorage.clear();
  vi.mocked(getBacklogFigures).mockResolvedValue(backlogFiguresFor(['swarmloop']));
});

describe('usePageState', () => {
  it('gives the page as it reported itself, with its defaults', async () => {
    const { result } = renderHook(
      () => {
        usePanelPage({ backlog: 'swarmloop', task: 'b04' });
        return usePageState();
      },
      { wrapper: SidePanelProvider },
    );

    await waitFor(() => expect(result.current.backlog).toBe('swarmloop'));
    expect(result.current).toEqual({ backlog: 'swarmloop', task: 'b04', run: null, loaded: true });
  });

  it('keeps the run and its loading state a run page reports', async () => {
    const { result } = renderHook(
      () => {
        usePanelPage({ backlog: 'billing', task: null, run: 'r-1', loaded: false });
        return usePageState();
      },
      { wrapper: SidePanelProvider },
    );

    await waitFor(() => expect(result.current.run).toBe('r-1'));
    expect(result.current).toEqual({ backlog: 'billing', task: null, run: 'r-1', loaded: false });
  });

  it('gives the empty state without a provider', () => {
    const { result } = renderHook(() => usePageState());

    expect(result.current).toEqual({ backlog: null, task: null, run: null, loaded: true });
  });
});

function Controls(): React.ReactElement {
  const { panel, openPlanner, close } = useSidePanel();
  const router = useRouter();
  usePanelPage({ backlog: 'swarmloop', task: 'b04' });
  return (
    <>
      <button onClick={() => openPlanner()}>open planner</button>
      <button onClick={close}>close it</button>
      <button onClick={() => router.push('/elsewhere')}>elsewhere</button>
      <p>open: {panel?.kind ?? 'none'}</p>
    </>
  );
}

function app(): void {
  render(
    <QueryWrapper>
      <LiveBridgeProvider>
        <SidePanelProvider>
          <Controls />
          <SidePanelHost />
          <SidePanelSlot kind="planner" render={(panel) => <p>about {panel.about}</p>} />
        </SidePanelProvider>
      </LiveBridgeProvider>
    </QueryWrapper>,
  );
}

describe('SidePanel on a desktop', () => {
  mediaWidth(1280);

  it('shows the planner that the URL names', async () => {
    window.history.pushState(null, '', '/?planner=&about=t-1');
    app();

    expect(await screen.findByText('about t-1')).toBeInTheDocument();
  });

  it('names the selected backlog in its header, whatever an old planner word names', async () => {
    window.history.pushState(null, '', '/?planner=main');
    app();

    expect(await screen.findByText('swarmloop')).toBeInTheDocument();
    expect(screen.queryByText('main')).not.toBeInTheDocument();
  });

  it('writes the planner with the page defaults', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));

    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();
    expect(await screen.findByText('swarmloop')).toBeInTheDocument();
    expect(screen.getByText('about b04')).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).toString()).toBe('planner=&about=b04');
  });

  it('closes by its button with a 40 px target and removes the words', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    const close = screen.getByRole('button', { name: 'Close panel' });
    expect(getComputedStyle(close).width).toBe('40px');
    await user.click(close);

    expect(screen.getByText('open: none')).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('is a temporary drawer 75% wide with a backdrop, over the app bar, closed by the backdrop', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    const dialog = screen.getByRole('dialog', { name: 'Planner' });
    const paper = dialog.closest('.MuiDrawer-paper') ?? dialog;
    expect(getComputedStyle(paper).width).toBe('75vw');
    expect(Number(getComputedStyle(dialog.closest('.MuiDrawer-root') as Element).zIndex)).toBeGreaterThan(1201);
    expect(await screen.findByText('swarmloop')).toBeInTheDocument();
    expect(screen.getByText(/the backlog planner: milestones/)).toBeInTheDocument();
    await user.click(document.querySelector('.MuiBackdrop-root') as Element);

    await waitFor(() => expect(screen.getByText('open: none')).toBeInTheDocument());
    expect(window.location.search).toBe('');
  });

  it('draws nothing of its content while closed', () => {
    app();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/^about /)).not.toBeInTheDocument();
  });

  it('closes when Back leaves the entry the open wrote', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    act(() => window.history.back());

    await waitFor(() => expect(screen.getByText('open: none')).toBeInTheDocument());
  });

  it('keeps the open panel across a page change by a link, and Back shows the page as it was', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    await user.click(screen.getByText('elsewhere'));

    await waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));
    expect(window.location.search).toBe('?planner=&about=b04');
    expect(screen.getByText('about b04')).toBeInTheDocument();

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(screen.getByText('about b04')).toBeInTheDocument();
  });

  it('carries no panel to a page after the panel was closed', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    await user.click(screen.getByText('close it'));
    await user.click(screen.getByText('elsewhere'));
    await waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));

    expect(window.location.search).toBe('');
    expect(screen.getByText('open: none')).toBeInTheDocument();
  });
});

describe('SidePanel on Back', () => {
  mediaWidth(1280);

  it('shows a page closed when Back returns to the page where the panel was closed', async () => {
    app();
    act(() => window.history.pushState(null, '', '/elsewhere?planner=&about=t-1'));
    expect(await screen.findByText('about t-1')).toBeInTheDocument();

    act(() => window.history.back());

    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(screen.getByText('open: none')).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});

describe('SidePanel on a phone', () => {
  mediaWidth(375);

  it('is a full-screen sheet that the back gesture closes', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    const dialog = screen.getByRole('dialog', { name: 'Planner' });
    expect(getComputedStyle(dialog.closest('.MuiDrawer-paper') ?? dialog).width).toBe('100%');

    act(() => window.history.back());

    await waitFor(() => expect(screen.getByText('open: none')).toBeInTheDocument());
  });
});
