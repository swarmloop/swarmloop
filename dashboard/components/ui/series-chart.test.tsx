import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeriesChart, SeriesLegend, type ChartLine } from './series-chart';

const minutes = { format: (value: number) => `${value} min`, floor: 1 };

const median: ChartLine = {
  key: 'checks',
  label: 'Checks',
  unit: 'minutes',
  color: 'rgb(1, 2, 3)',
  points: [
    { x: 0, y: 2 },
    { x: 1, y: 4 },
  ],
};

describe('SeriesChart', () => {
  it('draws each line with its colour, unit and dash', () => {
    const { container } = render(
      <SeriesChart
        lines={[median, { ...median, key: 'ci', color: 'rgb(4, 5, 6)', unit: 'seconds', dashed: true }]}
        left={minutes}
      />,
    );

    const [solid, dashed] = Array.from(container.querySelectorAll('polyline'));
    expect(solid).toHaveAttribute('stroke', 'rgb(1, 2, 3)');
    expect(solid).toHaveAttribute('data-unit', 'minutes');
    expect(solid).not.toHaveAttribute('stroke-dasharray');
    expect(dashed).toHaveAttribute('stroke', 'rgb(4, 5, 6)');
    expect(dashed).toHaveAttribute('data-unit', 'seconds');
    expect(dashed).toHaveAttribute('stroke-dasharray', '7 4');
  });

  it('scales the left axis to the largest value and writes zero as a plain 0', () => {
    render(<SeriesChart lines={[median]} left={minutes} ariaLabel="Chart" />);

    const chart = within(screen.getByRole('img', { name: 'Chart' }));
    expect(chart.getByText('4 min')).toBeInTheDocument();
    expect(chart.getByText('0')).toBeInTheDocument();
  });

  it('draws the right axis only when a line uses it', () => {
    const memory = { format: (value: number) => `${value} MB` };
    const { rerender } = render(<SeriesChart lines={[median]} left={minutes} right={memory} ariaLabel="Chart" />);
    expect(screen.queryByText('0 MB')).toBeNull();
    expect(screen.queryByText('4 MB')).toBeNull();

    rerender(
      <SeriesChart
        lines={[median, { ...median, key: 'ram', axis: 'right' }]}
        left={minutes}
        right={memory}
        ariaLabel="Chart"
      />,
    );
    expect(screen.getByText('4 MB')).toBeInTheDocument();
  });

  it('shows the x labels under the axis', () => {
    render(
      <SeriesChart
        lines={[median]}
        left={minutes}
        xLabels={[
          { x: 0, label: 'Mon' },
          { x: 1, label: 'Tue' },
        ]}
      />,
    );

    expect(screen.getByText('Mon')).toBeInTheDocument();
    expect(screen.getByText('Tue')).toBeInTheDocument();
  });

  it('draws a mark as a dashed vertical line with its label', () => {
    const { container } = render(
      <SeriesChart lines={[median]} left={minutes} marks={[{ x: 1, label: 'tuning, Tue' }]} />,
    );

    const mark = container.querySelector('g[data-mark] line');
    expect(mark).toHaveAttribute('stroke-dasharray', '7 4');
    expect(mark?.getAttribute('x1')).toBe(mark?.getAttribute('x2'));
    expect(screen.getByText('tuning, Tue')).toBeInTheDocument();
  });

  it('draws a mark in its own colour', () => {
    const { container } = render(
      <SeriesChart lines={[median]} left={minutes} marks={[{ x: 0.5, label: 'tuning, Mon', color: 'rgb(7, 8, 9)' }]} />,
    );

    expect(container.querySelector('g[data-mark] line')).toHaveAttribute('stroke', 'rgb(7, 8, 9)');
    expect(screen.getByText('tuning, Mon')).toHaveAttribute('fill', 'rgb(7, 8, 9)');
  });

  it('keeps the label of a mark at the edge inside the drawing', () => {
    render(<SeriesChart lines={[median]} left={minutes} marks={[{ x: 1, label: 'tuning, Tue' }]} />);

    expect(screen.getByText('tuning, Tue')).toHaveAttribute('text-anchor', 'end');
  });

  it('keeps room inside the plot before the first x and after the last when asked', () => {
    const points = (padding?: number) => {
      const { container, unmount } = render(<SeriesChart lines={[median]} left={minutes} xPadding={padding} />);
      const [first, last] = (container.querySelector('polyline')?.getAttribute('points') ?? '')
        .split(' ')
        .map((point) => Number(point.split(',')[0]));
      unmount();
      return [first, last];
    };

    const [flushFirst, flushLast] = points();
    const [paddedFirst, paddedLast] = points(0.5);
    expect(paddedFirst).toBeGreaterThan(flushFirst);
    expect(paddedLast).toBeLessThan(flushLast);
    expect(paddedFirst - flushFirst).toBeCloseTo(flushLast - paddedLast);
  });

  it('draws a dot for a line of one point', () => {
    const { container } = render(<SeriesChart lines={[{ ...median, points: [{ x: 0, y: 3 }] }]} left={minutes} />);

    expect(container.querySelectorAll('circle')).toHaveLength(1);
  });
});

describe('SeriesChart fitted to its card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('draws at the measured width one to one, and at 640 where nothing measures', () => {
    let measure: (width: number) => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          measure = (width) => callback([{ contentRect: { width } } as ResizeObserverEntry], this as never);
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<SeriesChart lines={[median]} left={minutes} fit height={240} ariaLabel="Chart" />);
    const chart = screen.getByRole('img', { name: 'Chart' });
    expect(chart).toHaveAttribute('viewBox', '0 0 640 240');

    act(() => measure(300));
    expect(chart).toHaveAttribute('viewBox', '0 0 300 240');
  });
});

describe('SeriesChart x labels in a narrow card', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('leaves out labels that would touch, keeping the last', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          callback([{ contentRect: { width: 200 } } as ResizeObserverEntry], this as never);
        }
        observe() {}
        disconnect() {}
      },
    );
    const days = ['17 Dec', '18 Dec', '19 Dec', '20 Dec', '21 Dec', '22 Dec', '23 Dec'];
    render(
      <SeriesChart
        lines={[{ ...median, points: days.map((_, x) => ({ x, y: x })) }]}
        left={minutes}
        fit
        xLabels={days.map((label, x) => ({ x, label }))}
      />,
    );

    expect(screen.getByText('23 Dec')).toBeInTheDocument();
    expect(screen.queryByText('22 Dec')).toBeNull();
    expect(screen.queryByText('21 Dec')).toBeNull();
    expect(screen.getByText('20 Dec')).toBeInTheDocument();
  });
});

describe('SeriesLegend', () => {
  it('lists every line', () => {
    render(<SeriesLegend lines={[median, { ...median, key: 'ci', label: 'CI', dashed: true }]} />);

    expect(screen.getByText('Checks')).toBeInTheDocument();
    expect(screen.getByText('CI')).toBeInTheDocument();
  });
});
