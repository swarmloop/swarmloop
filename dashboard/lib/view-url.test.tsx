import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useViewUrl } from './view-url';

function Probe() {
  const url = useViewUrl();
  return (
    <div>
      <p data-testid="shown">{`${url.pathname}|${url.words.toString()}`}</p>
      <button onClick={() => url.go({ words: { a: '2', b: null } })}>go</button>
      <button onClick={() => url.go({ words: { a: '1' } })}>same</button>
      <button onClick={() => url.replace({ words: { c: '3' } })}>replace</button>
    </div>
  );
}

const shown = () => screen.getByTestId('shown').textContent;

beforeEach(() => {
  window.history.pushState(null, '', '/runs/r?a=1&b=x');
});

describe('useViewUrl', () => {
  it('go pushes one entry, keeps other words and removes null words', async () => {
    render(<Probe />);
    const before = window.history.length;
    await userEvent.click(screen.getByText('go'));
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname + window.location.search).toBe('/runs/r?a=2');
    expect(shown()).toBe('/runs/r|a=2');
  });

  it('go to the current URL adds no entry', async () => {
    render(<Probe />);
    const before = window.history.length;
    await userEvent.click(screen.getByText('same'));
    expect(window.history.length).toBe(before);
  });

  it('replace adds no entry', async () => {
    render(<Probe />);
    const before = window.history.length;
    await userEvent.click(screen.getByText('replace'));
    expect(window.history.length).toBe(before);
    expect(window.location.search).toBe('?a=1&b=x&c=3');
  });

  it('a go kept from an older render keeps a word pushed since', async () => {
    const kept: { go?: ReturnType<typeof useViewUrl>['go'] } = {};
    function Keeper() {
      const url = useViewUrl();
      kept.go ??= url.go;
      return <button onClick={() => kept.go?.({ words: { c: '3' } })}>kept</button>;
    }
    render(<Keeper />);
    act(() => window.history.pushState(null, '', '/runs/r?a=1&b=x&d=4'));
    const before = window.history.length;
    await userEvent.click(screen.getByText('kept'));
    expect(window.history.length).toBe(before + 1);
    expect(window.location.search).toBe('?a=1&b=x&d=4&c=3');
  });

  it('Back restores the previous words', async () => {
    render(<Probe />);
    await userEvent.click(screen.getByText('go'));
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    });
    expect(shown()).toBe('/runs/r|a=1&b=x');
  });
});
