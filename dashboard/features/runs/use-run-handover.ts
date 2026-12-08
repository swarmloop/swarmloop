'use client';

import { useEffect, useRef } from 'react';
import { listRuns } from '../../lib/endpoints/endpoints';
import { useLiveBridge } from '../shell';
import { nextActiveKey, workIsOver } from './next-active';

/**
 * Opens the top run of the Active part when the open run's work ends while the page is on it.
 * A run first seen already over never hands over, and neither does one that waits for a person or a place.
 * The read of the Active part or the opening of a run that fails leaves the page where it is.
 */
export function useRunHandover({
  selected,
  q,
  open,
}: {
  selected: string;
  q: string;
  open: (key: string) => void;
}): void {
  const flow = useLiveBridge((snapshot) => snapshot.flow);
  const latest = useRef({ q, open });
  latest.current = { q, open };
  const watch = useRef({ key: selected, sawWork: false });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
    void listRuns({ part: 'active', q: latest.current.q }).then(
      (page) => {
        const key = nextActiveKey(page.runs, Date.now(), selected);
        if (key !== null && watch.current.key === selected && mounted.current) {
          latest.current.open(key);
        }
      },
      () => undefined,
    );
  }, [selected, flow]);
}
