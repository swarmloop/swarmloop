import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { checksView } from '../../../test/fixtures/checks-fixtures';
import { TimeCard } from './time-card';

describe('TimeCard', () => {
  it('shows the medians of both periods and the run counts', () => {
    render(<TimeCard view={checksView()} />);
    for (const text of ['1 h 6 min', '28 min', '22 min', '24 min']) {
      expect(within(screen.getByRole('table')).getByText(text)).toBeTruthy();
    }
    expect(screen.getByText(/43 runs finished in the last 24 hours, 193 in the last 7 days/)).toBeTruthy();
  });

  it('draws 7 day labels and a mark for each tuning merged within them', () => {
    const { container } = render(<TimeCard view={checksView()} />);
    for (const day of ['17 Dec', '18 Dec', '19 Dec', '20 Dec', '21 Dec', '22 Dec', '23 Dec']) {
      expect(screen.getAllByText(day).length).toBeGreaterThan(0);
    }
    const marks = [...container.querySelectorAll('[data-mark]')].map((mark) => mark.getAttribute('data-mark'));
    expect(marks).toEqual(['tuning, 23 Dec', 'tuning, 19 Dec']);
  });

  it('sits the days half a day in from the plot edges and each mark just after its day', () => {
    const { container } = render(<TimeCard view={checksView()} />);
    const at = (element: Element | null | undefined, name = 'x') => Number(element?.getAttribute(name));
    const labels = [...container.querySelectorAll('svg text')];
    const day = (name: string) => at(labels.find((text) => text.textContent === name));
    const mark = at(container.querySelector('[data-mark="tuning, 19 Dec"] line'), 'x1');
    const spacing = day('18 Dec') - day('17 Dec');
    expect(day('17 Dec') - 44).toBeCloseTo(spacing / 2);
    expect(mark).toBeGreaterThan(day('19 Dec'));
    expect(mark - day('19 Dec')).toBeLessThan(spacing / 2);
  });

  it('labels the y axis in minutes only', () => {
    const { container } = render(<TimeCard view={checksView()} />);
    const labels = [...container.querySelectorAll('svg text')].map((text) => text.textContent);
    expect(labels).toEqual(expect.arrayContaining(['66 min', '33 min', '0']));
    expect(labels).not.toContain('1 h 6 min');
  });

  it('draws checks as a solid line and CI as a dashed one', () => {
    const { container } = render(<TimeCard view={checksView()} />);
    const lines = container.querySelectorAll('polyline');
    expect(lines).toHaveLength(2);
    expect(lines[0].getAttribute('stroke')).toBe('var(--chart-active)');
    expect(lines[0].getAttribute('stroke-dasharray')).toBeNull();
    expect(lines[1].getAttribute('stroke')).toBe('var(--chart-axis)');
    expect(lines[1].getAttribute('stroke-dasharray')).toBeTruthy();
  });
});
