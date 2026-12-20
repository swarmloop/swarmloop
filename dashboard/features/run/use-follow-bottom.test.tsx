import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useFollowBottom } from './use-follow-bottom';

function Box({ total, follow }: { total: number; follow?: boolean }) {
  const { box, onScroll, unseen } = useFollowBottom(total, '', follow);
  return (
    <div ref={box} onScroll={onScroll} data-testid="box">
      {unseen ? 'unseen' : 'seen'}
    </div>
  );
}

function sized() {
  const box = screen.getByTestId('box');
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 100 });
  return box;
}

describe('useFollowBottom', () => {
  it('keeps the bottom in view as the total grows while it follows', () => {
    const { rerender } = render(<Box total={1} />);
    const box = sized();
    box.scrollTop = 0;

    rerender(<Box total={2} />);

    expect(box.scrollTop).toBe(1000);
    expect(screen.getByText('seen')).toBeInTheDocument();
  });

  it('stays where it is and says something new came when Follow is off', () => {
    const { rerender } = render(<Box total={1} follow={false} />);
    const box = sized();
    box.scrollTop = 40;

    rerender(<Box total={2} follow={false} />);

    expect(box.scrollTop).toBe(40);
    expect(screen.getByText('unseen')).toBeInTheDocument();
  });

  it('goes to the bottom when Follow is turned on', () => {
    const { rerender } = render(<Box total={1} follow={false} />);
    const box = sized();
    box.scrollTop = 40;
    fireEvent.scroll(box);
    rerender(<Box total={2} follow={false} />);

    rerender(<Box total={2} follow />);

    expect(box.scrollTop).toBe(1000);
    expect(screen.getByText('seen')).toBeInTheDocument();
  });
});
