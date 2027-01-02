import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ShownImage } from './file-url';
import { ImageViewer } from './image-viewer';

const series: ShownImage[] = [
  { path: '/files/r/images/plan/1/a.png', label: 'New look: Home, computer, light', pair: 'home-light' },
  { path: '/files/r/images/plan/1/b.png', label: 'Now: Home, computer, light', pair: 'home-light' },
  { path: '/files/r/images/plan/1/c.png', label: 'New look: Home, phone, light', pair: 'home-phone' },
];

function Opener({ images, index = 0 }: { images: ShownImage[]; index?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open ? <ImageViewer images={images} index={index} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function shown(): HTMLElement {
  return screen.getByRole('dialog');
}
function area(): HTMLElement {
  return within(shown()).getByRole('region', { name: 'Picture' });
}
function picture(): HTMLElement {
  return within(area()).getByRole('img');
}

describe('ImageViewer', () => {
  it('opens at the given picture, named by its words, with its place in the series', () => {
    render(<ImageViewer images={series} index={1} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Now: Home, computer, light' })).toBeInTheDocument();
    expect(picture()).toHaveAttribute('src', '/swarmloop-api/files/r/images/plan/1/b.png');
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
  });

  it('takes the keyboard focus on its scroll area', () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    expect(area()).toHaveFocus();
    expect(area()).toHaveAttribute('tabindex', '0');
  });

  it('goes to the next and the previous picture by its buttons, and stops at the ends', async () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Previous picture' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next picture' })).toBeDisabled();
    expect(area()).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Previous picture' }));
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
  });

  it('pages with the left and right arrow keys', async () => {
    render(<ImageViewer images={series} index={1} onClose={vi.fn()} />);

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
  });

  it('jumps to a picture from the strip and marks the open one', async () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    const strip = within(shown()).getByRole('list', { name: 'Pictures of the series' });
    expect(within(strip).getByRole('button', { name: `Show ${series[0]?.label}` })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await userEvent.click(within(strip).getByRole('button', { name: `Show ${series[2]?.label}` }));
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    expect(within(strip).getByRole('button', { name: `Show ${series[2]?.label}` })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('pages on a sideways swipe and not on a vertical drag', () => {
    render(<ImageViewer images={series} index={1} onClose={vi.fn()} />);

    const drag = (from: [number, number], to: [number, number]): void => {
      fireEvent.touchStart(area(), { touches: [{ clientX: from[0], clientY: from[1] }] });
      fireEvent.touchEnd(area(), { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
    };
    drag([200, 300], [190, 100]);
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    drag([200, 300], [80, 310]);
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    drag([80, 300], [200, 290]);
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
  });

  it('does not page when two fingers pinch, whichever one lifts first', () => {
    render(<ImageViewer images={series} index={1} onClose={vi.fn()} />);

    const first = { clientX: 200, clientY: 300 };
    const second = { clientX: 300, clientY: 300 };
    fireEvent.touchStart(area(), { touches: [first] });
    fireEvent.touchStart(area(), { touches: [first, second] });
    fireEvent.touchEnd(area(), { touches: [first], changedTouches: [second] });
    fireEvent.touchEnd(area(), { touches: [], changedTouches: [first] });
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
  });

  it('follows a resize of its area from the moment it opens', () => {
    const watched: { element: Element; notify: () => void }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly notify: () => void) {}
        observe(element: Element): void {
          watched.push({ element, notify: this.notify });
        }
        disconnect(): void {}
      },
    );
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    const box = area();
    expect(watched.map((one) => one.element)).toContain(box);
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 800 });
    act(() => watched.forEach((one) => one.notify()));
    expect(screen.getByText('More below')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('keeps the scroll place between pictures with the same pair and opens any other at its top', () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    const go = (name: string): void => {
      fireEvent.click(screen.getByRole('button', { name }));
    };
    area().scrollTop = 420;
    go('Next picture');
    fireEvent.load(picture());
    expect(area().scrollTop).toBe(420);

    go('Next picture');
    fireEvent.load(picture());
    expect(area().scrollTop).toBe(0);
  });

  it('switches between the full width and the whole picture', async () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    expect(picture()).toHaveStyle({ maxWidth: '100%' });
    expect(picture()).not.toHaveStyle({ maxHeight: '100%' });
    await userEvent.click(screen.getByRole('button', { name: 'Whole picture' }));
    expect(picture()).toHaveStyle({ maxHeight: '100%' });
    await userEvent.click(screen.getByRole('button', { name: 'Full width' }));
    expect(picture()).not.toHaveStyle({ maxHeight: '100%' });
  });

  it('shows a sign while there is more below and drops it at the end', () => {
    render(<ImageViewer images={series} index={0} onClose={vi.fn()} />);

    const box = area();
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 800 });
    fireEvent.load(picture());
    expect(screen.getByText('More below')).toBeInTheDocument();
    box.scrollTop = 1200;
    fireEvent.scroll(box);
    expect(screen.queryByText('More below')).not.toBeInTheDocument();
  });

  it('closes with Escape and with Close, and gives the focus back to what opened it', async () => {
    render(<Opener images={series} />);

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(within(shown()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('has no count, previous, next or strip for a single picture', () => {
    render(<ImageViewer images={series.slice(0, 1)} index={0} onClose={vi.fn()} />);

    expect(screen.queryByText(/ of /)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous picture' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next picture' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Pictures of the series' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('keeps the open picture when the series gains a picture before it', () => {
    const earlier: ShownImage = { path: '/files/r/images/plan/1/0.png', label: 'New look: Menu, computer, light' };
    const { rerender } = render(<ImageViewer images={series} index={1} onClose={vi.fn()} />);

    rerender(<ImageViewer images={[earlier, ...series]} index={1} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Now: Home, computer, light' })).toBeInTheDocument();
    expect(screen.getByText('3 of 4')).toBeInTheDocument();
  });
});
