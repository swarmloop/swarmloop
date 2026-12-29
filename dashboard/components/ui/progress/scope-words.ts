import type { OverviewMain, OverviewState } from '@contract/api';

export function stateWords(state: OverviewState): string {
  if (state.kind === 'moving') return 'All moving · nothing waits for you';
  if (state.kind === 'waits') return `${state.count} waits for you`;
  return `Blocked · ${state.why}`;
}

export function mainWords(main: OverviewMain): string {
  return main.red.length > 0 ? `main red in ${main.red.join(', ')}` : 'no red main';
}
