import type { OverviewMain, OverviewState } from '@contract/api';

export function stateWords(state: OverviewState): string {
  if (state.kind === 'moving') return 'All moving · nothing waits for you';
  if (state.kind === 'waits') return `${state.count} waits for you`;
  return `Blocked · ${state.why}`;
}

export function mainWords(main: OverviewMain): string {
  if (main.red.length > 0) return `main red in ${main.red.join(', ')}`;
  return main.green > 0 ? 'main green' : 'main not checked yet';
}
