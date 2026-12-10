import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePageHold } from './use-page-hold';

let observers: { report: () => void }[] = [];

function Page(): ReactElement {
  const { contentRef, minHeight, hold } = usePageHold();
  return (
    <div data-testid="page" style={{ minHeight }}>
      <div ref={contentRef} data-testid="content" />
      <button onClick={hold}>hold</button>
    </div>
  );
}

function setHeight(element: HTMLElement, height: number): void {
  Object.defineProperty(element, 'offsetHeight', { configurable: true, value: height });
}

/** The page scrolls to `y`, as a key, a scrollbar or any other input makes it do. */
function scrollPageTo(y: number): void {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
  fireEvent.scroll(window);
}

/** A hold on a page 2000 px tall whose content is 1500 px tall, with the content's size changes in the test's hands. */
function holdPage(): HTMLElement {
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(2000);
  render(<Page />);
  expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '100vh' });
  const content = screen.getByTestId('content');
  setHeight(content, 1500);
  fireEvent.click(screen.getByRole('button', { name: 'hold' }));
  return content;
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        observers.push({ report: this.callback });
      }
      disconnect(): void {
        observers = observers.filter((one) => one.report !== this.callback);
      }
    },
  );
});

afterEach(() => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('usePageHold', () => {
  it('keeps the page as tall as it was until the content is as tall again', () => {
    const content = holdPage();
    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '2000px' });

    act(() => observers[0].report());
    setHeight(content, 300);
    act(() => observers[0].report());
    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '2000px' });
    setHeight(content, 1500);
    act(() => observers[0].report());

    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '100vh' });
    expect(observers).toHaveLength(0);
  });

  it.each([
    ['a wheel', () => fireEvent.wheel(window)],
    ['a touch move', () => fireEvent.touchMove(window)],
    ['a window resize', () => fireEvent.resize(window)],
    [
      'the Page Down key',
      () => {
        fireEvent.keyDown(window, { key: 'PageDown' });
        scrollPageTo(800);
      },
    ],
    [
      'the Space key',
      () => {
        fireEvent.keyDown(window, { key: ' ' });
        scrollPageTo(800);
      },
    ],
    [
      'an arrow key that scrolls the page',
      () => {
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        scrollPageTo(40);
      },
    ],
  ])('lets go of the page at %s', (_name, scroll) => {
    holdPage();
    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '2000px' });

    scroll();

    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '100vh' });
  });

  it('keeps the page at a key that does not scroll', () => {
    holdPage();

    fireEvent.keyDown(window, { key: 'ArrowDown' });

    expect(screen.getByTestId('page')).toHaveStyle({ minHeight: '2000px' });
  });
});
