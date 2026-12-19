import { describe, expect, it } from 'vitest';
import { toneColor } from './tone-color';

describe('toneColor', () => {
  it('draws running work in the active blue and every other tone in its own colour', () => {
    expect(toneColor('working')).toBe('var(--chart-active)');
    expect(toneColor('person')).toBe('warning.main');
    expect(toneColor('error')).toBe('error.main');
    expect(toneColor('done')).toBe('var(--chart-done)');
  });
});
