import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RunPlace } from './run-place';

const backlog = { name: 'swarmloop', milestone: 3 };

describe('RunPlace', () => {
  it('links a part to its epic', () => {
    render(<RunPlace run={{ parentKey: 'epic-1', backlog: undefined }} />);

    const link = screen.getByRole('link', { name: 'Epic · epic-1' });
    expect(link).toHaveAttribute('href', '/runs/epic-1');
  });

  it('links a task to its backlog', () => {
    render(<RunPlace run={{ parentKey: undefined, backlog }} />);

    expect(screen.getByRole('link', { name: 'Open backlog swarmloop' })).toHaveTextContent('swarmloop · M3');
  });

  it('names only the epic when a run has both', () => {
    render(<RunPlace run={{ parentKey: 'epic-1', backlog }} />);

    expect(screen.getByRole('link', { name: 'Epic · epic-1' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open backlog/ })).not.toBeInTheDocument();
  });

  it('shows nothing for a run with neither', () => {
    render(<RunPlace run={{ parentKey: undefined, backlog: undefined }} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
