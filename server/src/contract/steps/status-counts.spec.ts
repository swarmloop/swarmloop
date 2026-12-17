import { countStatuses } from './status-counts';

describe('countStatuses', () => {
  it('leaves skipped out, counts running and green as running and the rest as waiting', () => {
    expect(countStatuses(['merged', 'running', 'green', 'skipped', 'waiting', 'pending', 'blocked'])).toEqual({
      merged: 1,
      running: 2,
      waiting: 3,
      total: 6,
    });
  });

  it('counts nothing for no statuses', () => {
    expect(countStatuses([])).toEqual({ merged: 0, running: 0, waiting: 0, total: 0 });
  });
});
