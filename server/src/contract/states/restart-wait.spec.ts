import { NO_SAMPLES_AFTER_RESTART } from './restart-wait';

describe('NO_SAMPLES_AFTER_RESTART', () => {
  it('reads as one plain line', () => {
    expect(NO_SAMPLES_AFTER_RESTART).toBe('No samples: the server that measured these containers restarted.');
  });
});
