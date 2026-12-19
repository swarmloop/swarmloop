'use client';

import { useEffect, useRef } from 'react';
import { useActiveRuns, useLiveBridge } from '../shell';
import { nextActiveKey, workIsOver } from './next-active';

/**
 * Opens the top run of the Active part when the open run's work ends while the page is on it.
 * A run first seen already over never hands over, and neither does one that waits for a person or a place.
 * The next run comes from the live active list the left list shows, with no read. A list that holds no other run, or
 * a run that fails to open, leaves the page where it is.
 */
export function useRunHandover({ selected, open }: { selected: string; open: (key: string) => void }): void {
  const flow = useLiveBridge((snapshot) => snapshot.flow);
  const activeRuns = useActiveRuns();
  const latest = useRef(open);
  latest.current = open;
  // The list is read when the work ends, not when it changes: the effect below runs for the flow.
  const active = useRef(activeRuns);
  active.current = activeRuns;
  const watch = useRef({ key: selected, sawWork: false });
  useEffect(() => {
    if (watch.current.key !== selected) {
      watch.current = { key: selected, sawWork: false };
    }
    if (flow === null || flow.key !== selected) {
      return;
    }
    if (!workIsOver(flow.state, flow.stateReason)) {
      watch.current.sawWork = true;
      return;
    }
    if (!watch.current.sawWork) {
      return;
    }
    watch.current.sawWork = false;
    const key = nextActiveKey(active.current, Date.now(), selected);
    if (key !== null) {
      latest.current(key);
    }
  }, [selected, flow]);
}
