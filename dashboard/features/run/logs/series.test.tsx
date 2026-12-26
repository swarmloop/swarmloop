import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ResourceChart, resourceLines } from './series';

describe('SeriesChart', () => {
  it('says the samples were removed with the run’s old files only for a run whose files were removed and has none', () => {
    const { rerender } = render(<ResourceChart samples={[]} filesRemoved />);
    expect(screen.getByText(/CPU and memory samples were removed with the run.s old files/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'CPU and memory' })).toBeNull();

    rerender(<ResourceChart samples={[]} />);
    expect(screen.queryByText(/were removed/)).toBeNull();

    rerender(<ResourceChart samples={[{ cpu: 1, memory: 2 }]} filesRemoved />);
    expect(screen.queryByText(/were removed/)).toBeNull();
  });

  it('shows the last CPU value in the legend', () => {
    render(
      <ResourceChart
        samples={[
          { cpu: 12, memory: 1000 },
          { cpu: 42, memory: 2000 },
        ]}
      />,
    );

    expect(screen.getByText('CPU 0.4 cores')).toBeInTheDocument();
  });

  it('shows the last CPU in cores in the single-series legend', () => {
    render(
      <ResourceChart
        samples={[
          { cpu: 100, memory: 1024 * 1024 },
          { cpu: 630, memory: 2 * 1024 * 1024 },
        ]}
      />,
    );

    expect(screen.getByText('CPU 6.3 cores')).toBeInTheDocument();
    expect(screen.getByText('memory 2 MB')).toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it('draws the chart with its accessible name', () => {
    render(<ResourceChart samples={[{ cpu: 12, memory: 1000 }]} />);

    expect(screen.getByRole('img', { name: 'CPU and memory' })).toBeInTheDocument();
  });

  it('scales the CPU axis in cores to a peak above one core', () => {
    render(
      <ResourceChart
        samples={[
          { cpu: 100, memory: 1024 * 1024 },
          { cpu: 630, memory: 2 * 1024 * 1024 },
        ]}
      />,
    );

    const chart = within(screen.getByRole('img', { name: 'CPU and memory' }));
    expect(chart.getByText('6.3')).toBeInTheDocument();
    expect(chart.getByText('2 MB')).toBeInTheDocument();
  });

  it('writes the zero of both axes as a plain 0', () => {
    render(
      <ResourceChart
        samples={[
          { cpu: 100, memory: 1024 * 1024 },
          { cpu: 630, memory: 2 * 1024 * 1024 },
        ]}
      />,
    );

    expect(within(screen.getByRole('img', { name: 'CPU and memory' })).getAllByText('0')).toHaveLength(2);
  });

  it('draws one pair of lines with the cores in the active blue and the memory dashed in the axis grey', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
    const { container } = render(
      <ResourceChart
        samples={[]}
        lines={[
          {
            label: 'agent',
            samples: [
              { at: at(0), cpu: 10, memory: 100 * 1024 },
              { at: at(1), cpu: 150, memory: 200 * 1024 },
            ],
          },
        ]}
      />,
    );

    const [cores, memory] = Array.from(container.querySelectorAll('svg[role="img"] polyline'));
    expect(cores).toHaveAttribute('stroke', 'var(--chart-active)');
    expect(memory).toHaveAttribute('stroke', 'var(--chart-axis)');
    expect(memory).toHaveAttribute('stroke-dasharray');
  });

  it('shows the last CPU in cores and the last memory of each line in the legend', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
    render(
      <ResourceChart
        samples={[]}
        lines={[
          {
            label: 'agent',
            samples: [
              { at: at(0), cpu: 10, memory: 100 * 1024 },
              { at: at(1), cpu: 150, memory: 200 * 1024 },
            ],
          },
          { label: 'setup', samples: [{ at: at(0), cpu: 30, memory: 300 * 1024 }] },
        ]}
      />,
    );

    expect(screen.getByText('agent 1.5 cores · 200 KB')).toBeInTheDocument();
    expect(screen.getByText('setup 0.3 cores · 300 KB')).toBeInTheDocument();
  });

  it('draws a CPU and a memory dot for a line of one sample', () => {
    const { container } = render(
      <ResourceChart
        samples={[]}
        lines={[{ label: 'setup', samples: [{ at: '2026-01-01T00:00:00.000Z', cpu: 30, memory: 300 * 1024 }] }]}
      />,
    );

    expect(container.querySelectorAll('svg[role="img"] circle')).toHaveLength(2);
  });

  it('maps CPU to a left line and memory to a dashed right line', () => {
    const [cpu, mem] = resourceLines([{ cpu: 10, memory: 100 }]);

    expect(cpu).toMatchObject({ unit: 'cores', color: 'var(--chart-active)', points: [{ x: 0, y: 10 }] });
    expect(cpu.axis).toBeUndefined();
    expect(mem).toMatchObject({ axis: 'right', dashed: true, color: 'var(--chart-axis)' });
  });
});
