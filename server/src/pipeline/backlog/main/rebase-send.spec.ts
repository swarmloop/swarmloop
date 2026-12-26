import type { CommandEntity } from '../../../history/entities';
import { lastTryOf } from './rebase-send';

const KEY = 'main-wait-run-1-t-web@abc';

/** Commands newest first, each named by its key. */
const stored = (...keys: (string | null)[]): CommandEntity[] =>
  keys.map((idempotencyKey, index) => ({ id: `command-${index}`, idempotencyKey }) as CommandEntity);

describe('lastTryOf', () => {
  it('is the newest try after an outage when there is one, whatever came after the first try', () => {
    const commands = stored(`${KEY}-after-b`, `${KEY}-after-a`, KEY);
    expect(lastTryOf(commands, KEY)?.id).toBe('command-0');
  });

  it('is the first try when no try came after it', () => {
    expect(lastTryOf(stored('main-wait-run-2-t-web@abc', KEY), KEY)?.id).toBe('command-1');
  });

  it('is null when the newest command only starts with the key of the move', () => {
    expect(lastTryOf(stored(`${KEY}-more`, `${KEY}-afterwards`), KEY)).toBeNull();
  });

  it('is null when the run has no command of the move', () => {
    expect(lastTryOf(stored(null, 'main-wait-run-2-t-web@abc'), KEY)).toBeNull();
    expect(lastTryOf([], KEY)).toBeNull();
  });
});
