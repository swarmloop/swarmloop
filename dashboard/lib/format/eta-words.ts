import type { RunEta } from '@contract/views/eta';
import { etaWords } from '@contract/views/eta';
import { localTime } from './format';

/**
 * The words of an estimate counted down to `now`, so a surface that ticks `now` needs no new request, and the time left (null when there is none).
 * An estimate with no time (it waits for you, or takes longer than usual) shows its words in place of a time; so does one past its end.
 */
export function etaText(eta: RunEta, now: number): { text: string; tip: string; leftMs: number | null } {
  return etaWords(eta, now, localTime);
}
