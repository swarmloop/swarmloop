import type { LastPassFailure } from '@contract/views/run-summary';

/** A failed pass as the dashboard receives it. */
export function passFailure(overrides: Partial<LastPassFailure> = {}): LastPassFailure {
  return {
    message: 'implement failed: boom (E-abcd1234)',
    errorId: 'E-abcd1234',
    since: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}
