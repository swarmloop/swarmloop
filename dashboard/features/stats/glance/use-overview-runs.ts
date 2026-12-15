import { useActiveRuns, useLiveBridge } from '../../shell';
import type { RunSummary } from '@contract/api';

interface OverviewRuns {
  /** The list has arrived. */
  loaded: boolean;
  /** The list never arrived because its request failed; the live list has no read that can fail. */
  failed: boolean;
  active: RunSummary[];
}

/** The active runs, from the live list the shell keeps; nothing is read for them. */
export function useOverviewRuns(): OverviewRuns {
  const active = useActiveRuns();
  const loaded = useLiveBridge((snapshot) => snapshot.loaded);
  return { loaded, failed: false, active };
}
