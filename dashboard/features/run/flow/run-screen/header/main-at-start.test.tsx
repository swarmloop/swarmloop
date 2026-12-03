import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MainAtStartLines } from './main-at-start';

describe('MainAtStartLines', () => {
  it('says each state of main in plain words, one line per repository', () => {
    render(
      <MainAtStartLines
        mains={[
          { repository: 'a', state: 'red' },
          { repository: 'b', state: 'pending' },
          { repository: 'c', state: 'green' },
          { repository: 'd', state: 'none' },
          { repository: 'e', state: 'unreadable' },
        ]}
      />,
    );
    expect(screen.getByText('main of a was red at the start')).toBeTruthy();
    expect(screen.getByText('main of b had CI running at the start')).toBeTruthy();
    expect(screen.getByText('main of c was green at the start')).toBeTruthy();
    expect(screen.getByText('main of d had no CI at the start')).toBeTruthy();
    expect(screen.getByText('main of e could not be read at the start')).toBeTruthy();
  });

  it('shows nothing without a reading', () => {
    const { container } = render(<MainAtStartLines mains={undefined} />);
    expect(container.textContent).toBe('');
  });
});
