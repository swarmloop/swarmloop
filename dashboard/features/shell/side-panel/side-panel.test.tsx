import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mediaWidth } from '../../../test/viewport';
import { SidePanelHost, SidePanelProvider, SidePanelSlot, usePanelPage, useSidePanel } from '..';

function Controls(): React.ReactElement {
  const { panel, openPlanner, openBrief, close } = useSidePanel();
  usePanelPage({ backlog: 'swarmloop', task: 'b04' });
  return (
    <>
      <button onClick={() => openPlanner()}>open planner</button>
      <button onClick={() => openBrief('f95-x')}>open brief</button>
      <button onClick={close}>close it</button>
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

  it('shows a column that carries the content of its own kind, with the page defaults', async () => {
    const user = userEvent.setup();
    app();
    expect(screen.queryByRole('heading', { name: 'Planner' })).not.toBeInTheDocument();
    await user.click(screen.getByText('open planner'));

    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();
    expect(screen.getByText('planner of swarmloop about b04')).toBeInTheDocument();
    expect(screen.queryByText(/^brief of/)).not.toBeInTheDocument();
  });

  it('shows one panel at a time', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open planner'));
    await user.click(screen.getByText('open brief'));

    expect(screen.getByText('brief of f95-x')).toBeInTheDocument();
    expect(screen.queryByText(/^planner of/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
  });

  it('closes by its button with a 40 px target', async () => {
    const user = userEvent.setup();
    app();
    await user.click(screen.getByText('open brief'));
    const close = screen.getByRole('button', { name: 'Close panel' });
    expect(getComputedStyle(close).width).toBe('40px');
    await user.click(close);

    expect(screen.getByText('open: none')).toBeInTheDocument();
  });
});

describe('SidePanel on a phone', () => {
  mediaWidth(375);

  it('is a full-screen sheet that the back gesture closes', async () => {
    const user = userEvent.setup();
    app();
    const before = window.history.length;
    await user.click(screen.getByText('open planner'));
    expect(screen.getByRole('dialog', { name: 'Planner' })).toBeInTheDocument();
    expect(window.history.length).toBe(before + 1);

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(screen.getByText('open: none')).toBeInTheDocument();
  });

  it('does not close a panel opened since when the pop of its own close arrives', () => {
    app();
    act(() => screen.getByText('open brief').click());
    expect(window.history.state).toEqual({ sidePanel: true });
    act(() => screen.getByRole('button', { name: 'Close panel' }).click());
    act(() => screen.getByText('open planner').click());
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(screen.getByText('open: planner')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByText('open: none')).toBeInTheDocument();
  });
});
