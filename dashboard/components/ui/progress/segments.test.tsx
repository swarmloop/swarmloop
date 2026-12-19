import { render, screen } from '@testing-library/react';
import { createTheme } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';
import { Segments, type Segment } from './segments';

const DIVIDER = createTheme().palette.divider;

const PARTS: Segment[] = [
  { key: 'merged', value: 10, color: 'success.main', label: 'merged' },
  { key: 'running', value: 4, color: 'var(--chart-active)', label: 'running' },
  { key: 'waiting', value: 0, color: 'action.disabled', label: 'waiting' },
];

describe.each(['ring', 'bar'] as const)('Segments as a %s', (shape) => {
  it('draws one segment per state above 0, whatever the item count', () => {
    render(<Segments shape={shape} segments={PARTS} />);
    expect(screen.getAllByTestId('segment').map((s) => s.dataset.key)).toEqual(['merged', 'running']);
  });

  it('draws only the track when no value is above 0', () => {
    render(<Segments shape={shape} segments={PARTS.map((part) => ({ ...part, value: 0 }))} />);
    expect(screen.queryAllByTestId('segment')).toHaveLength(0);
    expect(screen.getByTestId('segments-track')).toBeInTheDocument();
  });

  it('says the parts in words', () => {
    render(<Segments shape={shape} segments={PARTS} label="Tasks" />);
    expect(screen.getByRole('img', { name: 'Tasks: merged 10, running 4, waiting 0' })).toBeInTheDocument();
  });
});

describe('Segments bar size', () => {
  it('is 6 high by default and 3 high when thin', () => {
    const { rerender } = render(<Segments shape="bar" segments={PARTS} />);
    expect(screen.getByTestId('segments-track')).toHaveStyle({ height: '6px' });

    rerender(<Segments shape="bar" segments={PARTS} size="thin" />);
    expect(screen.getByTestId('segments-track')).toHaveStyle({ height: '3px' });
  });
});

describe('Segments gaps', () => {
  it('a bar has one gap between states: segments minus one', () => {
    render(<Segments shape="bar" segments={PARTS} />);
    const gaps = screen.getAllByTestId('segment').filter((s) => getComputedStyle(s).marginLeft === '6px');
    expect(gaps).toHaveLength(1);
  });

  it('a bar shows no track behind its parts', () => {
    render(<Segments shape="bar" segments={PARTS} />);
    expect(getComputedStyle(screen.getByTestId('segments-track')).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  });

  it('an empty bar shows one divider-coloured track', () => {
    render(<Segments shape="bar" segments={PARTS.map((part) => ({ ...part, value: 0 }))} />);
    expect(getComputedStyle(screen.getByTestId('segments-track')).backgroundColor).toBe(DIVIDER);
  });

  it('a ring track uses the divider colour', () => {
    render(<Segments shape="ring" segments={PARTS} />);
    expect(getComputedStyle(screen.getByTestId('segments-track')).color).toBe(DIVIDER);
  });

  it('a ring has no gap with a single state', () => {
    render(<Segments shape="ring" segments={[PARTS[0]]} />);
    const [segment] = screen.getAllByTestId('segment');
    const length = Number(segment.getAttribute('stroke-dasharray')?.split(' ')[0]);
    expect(length).toBeCloseTo(2 * Math.PI * 47, 1);
  });

  it('a ring cuts a gap at each state', () => {
    render(<Segments shape="ring" segments={PARTS} />);
    const lengths = screen
      .getAllByTestId('segment')
      .map((s) => Number(s.getAttribute('stroke-dasharray')?.split(' ')[0]));
    expect(lengths[0]).toBeCloseTo((10 / 14) * 2 * Math.PI * 47 - 4, 1);
  });

  it('a ring shows its middle', () => {
    render(
      <Segments shape="ring" segments={PARTS}>
        <p>45%</p>
      </Segments>,
    );
    expect(screen.getByText('45%')).toBeInTheDocument();
  });
});

describe('Segments words', () => {
  it('uses the words a part brings instead of its value', () => {
    render(<Segments shape="bar" segments={[{ ...PARTS[0], text: 'half of the time' }]} />);
    expect(screen.getByRole('img', { name: 'half of the time' })).toBeInTheDocument();
  });
});
