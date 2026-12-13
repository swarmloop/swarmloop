import { refreshDue } from './refresh-due';

describe('refreshDue', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');

  it('is due when never tried or unreadable', () => {
    expect(refreshDue(null, now)).toBe(true);
    expect(refreshDue('not a time', now)).toBe(true);
  });

  it('is not due within a day', () => {
    expect(refreshDue('2026-12-10T12:00:00.001Z', now)).toBe(false);
  });

  it('is due at a day and after', () => {
    expect(refreshDue('2026-12-10T12:00:00.000Z', now)).toBe(true);
    expect(refreshDue('2026-12-01T00:00:00.000Z', now)).toBe(true);
  });
});
