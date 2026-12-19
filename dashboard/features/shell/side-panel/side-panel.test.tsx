import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRouter } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { mediaWidth } from '../../../test/environment/viewport';
import { SidePanelHost, SidePanelProvider, SidePanelSlot, usePanelPage, useSidePanel } from '..';

function Controls(): React.ReactElement {
  const { panel, openPlanner, openBrief, close } = useSidePanel();
  const router = useRouter();
  usePanelPage({ backlog: 'swarmloop', task: 'b04' });
  return (
    <>
      <button onClick={() => openPlanner()}>open planner</button>
      <button onClick={() => openBrief('f95-x')}>open brief</button>
      <button onClick={close}>close it</button>
      <button onClick={() => router.push('/elsewhere')}>elsewhere</button>
      <p>open: {panel?.kind ?? 'none'}</p>
    </>
  );
}

function app(): void {
  render(
    <SidePanelProvider>
      <Controls />
      <SidePanelHost />
      <SidePanelSlot
        kind="planner"
        render={(panel) => (
          <p>
            planner of {panel.backlog} about {panel.about}
          </p>
        )}
      />
      <SidePanelSlot kind="brief" render={(panel) => <p>brief of {panel.runKey}</p>} />
    </SidePanelProvider>,
  );
}

describe('SidePanel on a desktop', () => {
  mediaWidth(1280);

  it('shows the brief that the URL names', async () => {
    window.history.pushState(null, '', '/?brief=run-1');
    app();

    expect(await screen.findByText('brief of run-1')).toBeInTheDocument();
  });

  it('writes the planner with the page defaults and removes the brief', async () => {
    const user = userEvent.setup();
    window.history.pushState(null, '', '/?brief=f95-x');
    app();
    await user.click(screen.getByText('open planner'));

    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();
    expect(screen.getByText('planner of swarmloop about b04')).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).toString()).toBe('planner=swarmloop&about=b04');
  });

  it('shows one panel at a time: a brief removes the planner words', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    await user.click(screen.getByText('open brief'));

    expect(screen.getByText('brief of f95-x')).toBeInTheDocument();
    expect(screen.queryByText(/^planner of/)).not.toBeInTheDocument();
    expect(window.location.search).toBe('?brief=f95-x');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
  });

  it('closes by its button with a 40 px target and removes the words', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open brief'));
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
    expect(screen.getByText('swarmloop')).toBeInTheDocument();
    expect(screen.getByText(/the backlog planner: milestones/)).toBeInTheDocument();
    await user.click(document.querySelector('.MuiBackdrop-root') as Element);

    await waitFor(() => expect(screen.getByText('open: none')).toBeInTheDocument());
    expect(window.location.search).toBe('');
  });

  it('draws nothing of its content while closed', () => {
    app();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/^planner of/)).not.toBeInTheDocument();
  });

  it('closes when Back leaves the entry the open wrote', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open brief'));
    act(() => window.history.back());

    await waitFor(() => expect(screen.getByText('open: none')).toBeInTheDocument());
  });

  it('keeps the open panel across a page change by a link, and Back shows the page as it was', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open brief'));
    await user.click(screen.getByText('elsewhere'));

    await waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));
    expect(window.location.search).toBe('?brief=f95-x');
    expect(screen.getByText('brief of f95-x')).toBeInTheDocument();

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(screen.getByText('brief of f95-x')).toBeInTheDocument();
  });

  it('carries no panel to a page after the panel was closed', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open brief'));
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
    act(() => window.history.pushState(null, '', '/elsewhere?brief=f95-x'));
    expect(await screen.findByText('brief of f95-x')).toBeInTheDocument();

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
