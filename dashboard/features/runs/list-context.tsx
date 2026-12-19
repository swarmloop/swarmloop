'use client';

import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext } from 'react';
import type { RunSummary } from '@contract/api';
import type { useLiveActions } from '../shell';
import type { useRuns } from './use-runs';

type RunsList = ReturnType<typeof useRuns> & {
  showList: ReturnType<typeof useLiveActions>['showList'];
  /** Asks to remove a run; the shell's one confirm dialog answers. */
  askRemove: (run: RunSummary) => void;
  /** Opens a run's page and starts the page hold: the one way to open a run from a list. */
  openRun: (key: string) => void;
  /** Opens the New run dialog: the one way to start a run from a list. */
  openNewRun: () => void;
};

const RunsListContext = createContext<RunsList | null>(null);

/** Hands the shell's one run list, its remove dialog and its one openRun and openNewRun to the pages under it. */
export function RunsListProvider({ value, children }: { value: RunsList; children: ReactNode }): ReactElement {
  return <RunsListContext.Provider value={value}>{children}</RunsListContext.Provider>;
}

export function useRunsList(): RunsList {
  const list = useContext(RunsListContext);
  if (!list) {
    throw new Error('useRunsList needs a RunsListProvider');
  }
  return list;
}
