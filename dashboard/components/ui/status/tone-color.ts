import type { StateTone } from '@contract/states/run-state';

/** One color rule for every state: who acts next. */
export function toneColor(tone: StateTone): string {
  return {
    working: 'var(--chart-active)',
    person: 'warning.main',
    error: 'error.main',
    done: 'var(--chart-done)',
    neutral: 'var(--swarmloop-skipped, #8a847a)',
  }[tone];
}
