import type { MainAtStart } from '@contract/api';

const SAID: Record<MainAtStart['state'], string> = {
  green: 'was green at the start',
  pending: 'had CI running at the start',
  red: 'was red at the start',
  none: 'had no CI at the start',
  unreadable: 'could not be read at the start',
};

/** One line per repository: what its main was when the run started. Empty for a run that has no reading. */
export function mainAtStartDetail(mains: MainAtStart[] | undefined): string[] {
  return (mains ?? []).map(({ repository, state }) => `main of ${repository} ${SAID[state]}`);
}

/** True when the main of any repository was red when the run started. */
export function redMain(mains: MainAtStart[] | undefined): boolean {
  return (mains ?? []).some(({ state }) => state === 'red');
}
