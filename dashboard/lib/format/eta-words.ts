import type { RunEta } from '@contract/views/eta';
import { etaAt, etaWords } from '@contract/views/eta';
import { localTime } from './format';

/**
 * The words of an estimate counted down to `now`, so a surface that ticks `now` needs no new request.
 * An estimate with no time (it waits for you, or takes longer than usual) shows its words in place of a time.
 */
export function etaText(eta: RunEta, now: number): { text: string; tip: string } {
  return etaWords(etaAt(eta, now), localTime);
}
