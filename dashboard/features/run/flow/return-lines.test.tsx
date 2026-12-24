import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTheme } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { ReturnLines } from './return-lines';
import type { ReturnRoute } from './return-route';
import { returnKey } from './return-words';

const returns: FlowView['returns'] = [
  { counter: 'checks', count: 1, from: 'checks', to: 'implement', words: 'Checks sent it back: dashboard tests' },
  {
    counter: 'review',
    count: 2,
    from: 'code-review',
    to: 'implement',
    words: 'Code review sent it back: requirements, quality',
  },
];
const CHECKS_LINE = 'checks → implement · once · Checks sent it back: dashboard tests';
const REVIEW_LINE = 'code review → implement · 2 times · Code review sent it back: requirements, quality';

const route = (edge: FlowView['returns'][number], x: number, lane: number): ReturnRoute => ({
  counter: edge.counter,
  key: returnKey(edge),
  path: `M${x} 78V${lane}H300V77`,
  start: { x, y: 78 },
  end: { x: 300, y: 77 },
  tag: { y: lane },
});
const routes = [route(returns[0], 500, 68), route(returns[1], 700, 52)];

describe('ReturnLines', () => {
  it('draws one line per return in the theme secondary text color', () => {
    const { container } = render(<ReturnLines returns={returns} routes={routes} phone={false} />);

    const lines = container.querySelectorAll('[data-testid="return-lines"] path[data-return]');
    expect([...lines].map((line) => line.getAttribute('data-return'))).toEqual(['checks', 'review']);
    for (const line of lines) {
      expect(line).toHaveAttribute('stroke', createTheme().palette.text.secondary);
    }
  });

  it('labels each bracket with its section, "sent it back" and the count, never the target, and names it in full words', () => {
    render(<ReturnLines returns={returns} routes={routes} phone={false} />);

    const checks = screen.getByLabelText(CHECKS_LINE);
    expect(checks).toHaveTextContent(/^checks sent it back×1$/);
    expect(screen.getByLabelText(REVIEW_LINE)).toHaveTextContent(/^code review sent it back×2$/);
    expect(checks).not.toHaveTextContent('implement');
  });

  it('centres the label on its bracket, between the sender and the target, in the returns colour', () => {
    render(<ReturnLines returns={returns} routes={routes} phone={false} />);

    const label = screen.getByLabelText(REVIEW_LINE);
    expect(label).toHaveStyle({
      position: 'absolute',
      left: '500px',
      top: '52px',
      transform: 'translate(-50%, -50%)',
      color: 'var(--chart-returns)',
    });
  });

  it('opens the full words and marks the line active when its note is hovered', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = render(<ReturnLines returns={returns} routes={routes} phone={false} />);

    await user.hover(screen.getByLabelText(REVIEW_LINE));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(REVIEW_LINE);
    const active = container.querySelector('path[data-return="review"]');
    expect(active).toHaveAttribute('stroke-width', '1.75');
    expect(active).toHaveAttribute('opacity', '1');
    expect(container.querySelector('path[data-return="checks"]')).toHaveAttribute('opacity', '0.25');
  });

  it('opens the same words when the line itself is hovered', async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = render(<ReturnLines returns={returns} routes={routes} phone={false} />);

    await user.hover(container.querySelector('path[data-return-hit="checks"]')!);

    expect(await screen.findByRole('tooltip')).toHaveTextContent(CHECKS_LINE);
  });

  it('keeps the notes in a row on a phone and draws no note over a line', () => {
    render(<ReturnLines returns={returns} routes={routes} phone />);

    const note = screen.getByLabelText(CHECKS_LINE);
    expect(note).not.toHaveStyle({ position: 'absolute' });
    expect(note).toHaveStyle({ minHeight: '40px' });
  });

  it('keeps a note in the row when its return has no line, and draws no lines at all without routes', () => {
    const { container } = render(<ReturnLines returns={returns} routes={[]} phone={false} />);

    expect(screen.getByLabelText(CHECKS_LINE)).not.toHaveStyle({ position: 'absolute' });
    expect(screen.getByLabelText(REVIEW_LINE)).toBeInTheDocument();
    expect(container.querySelector('[data-testid="return-lines"]')).toBeNull();
  });

  it('gives two rebase lines each its own tag and bracket', async () => {
    const user = userEvent.setup({ delay: null });
    const rebase = (to: string): FlowView['returns'][number] => ({
      counter: 'rebase',
      count: 1,
      from: 'pipeline',
      to,
      words: `The target branch moved and the run was rebased; it went on to ${to}`,
    });
    const rebases = [rebase('implement'), rebase('checks')];
    const { container } = render(
      <ReturnLines returns={rebases} routes={[route(rebases[0], 500, 68), route(rebases[1], 700, 52)]} phone={false} />,
    );

    expect(screen.getAllByText('rebased')).toHaveLength(2);
    const hits = container.querySelectorAll('path[data-return-hit="rebase"]');
    await user.hover(hits[0]);

    const paths = container.querySelectorAll('path[data-return="rebase"]');
    expect([...paths].map((path) => path.getAttribute('opacity'))).toEqual(['1', '0.25']);
  });
});
