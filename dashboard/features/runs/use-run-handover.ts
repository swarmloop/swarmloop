'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { isPlanned } from '@contract/states/planned';
import { isActiveRun } from '@contract/states/waits';
import { backlogHref, useActiveList, useLiveBridge, useSelectedBacklog } from '../shell';
import { panelOrder } from './panel-order';

/**
 * Moves the page on when the open run leaves the active runs, as the left list says it does: it is merged, closed or
 * skipped, or no longer watched. A run that waits on its watched merge stays open until it merges. The page opens the
 * first run of the selected backlog's list without it, else that backlog's Overview. A run that fails or is stopped stays
 * open, and so does one first seen already over. Nothing moves while the active list has not loaded; the move waits for it.
 */
export function useRunHandover({ selected, open }: { selected: string; open: (key: string) => void }): void {
  const flow = useLiveBridge((snapshot) => snapshot.flow);
  const { runs, loaded } = useActiveList();
  const { name } = useSelectedBacklog();
  const router = useRouter();
  // The list and the backlog are read when the run ends, not when they change: the effect below runs for the flow.
  const latest = useRef({ open, runs, name });
  latest.current = { open, runs, name };
  const watch = useRef({ key: selected, sawWork: false });
  useEffect(() => {
    if (watch.current.key !== selected) {
      watch.current = { key: selected, sawWork: false };
    }
    if (flow === null || flow.key !== selected) {
      return;
    }
    if (isActiveRun(flow.state, flow.stateReason) || isPlanned(flow.state, flow.stateReason)) {
      watch.current.sawWork = true;
      return;
    }
    if (!watch.current.sawWork || !loaded) {
      return;
    }
    watch.current.sawWork = false;
    const { open: openRun, runs: rows, name: backlog } = latest.current;
    const next = panelOrder(rows, backlog).tops.find((run) => run.key !== selected);
    if (next) {
      openRun(next.key);
    } else {
      router.push(backlogHref('/', backlog));
    }
  }, [selected, flow, loaded, router]);
}
