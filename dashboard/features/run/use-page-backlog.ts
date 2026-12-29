'use client';

import { useEffect, useState } from 'react';
import type { FlowView } from '@contract/api';
import { useRunsList } from '../runs';
import { runBacklog, useActiveList, usePanelPage } from '../shell';

/**
 * Says to the one selected backlog which backlog this run's page belongs to. The flow counts only for its own run,
 * because the run flow keeps the previous run's flow while the next one loads. Until then the page holds the backlog its
 * list row holds (a part's, its epic's), and keeps it for this run after the list is left, since the lists reset when the
 * Runs page is left.
 */
export function usePageBacklog(runKey: string, flow: FlowView | null): void {
  const shown = useRunsList().runs;
  const active = useActiveList().runs;
  const row = runBacklog(runKey, shown) ?? runBacklog(runKey, active);
  const [kept, setKept] = useState<{ run: string; name: string } | null>(null);
  useEffect(() => {
    if (row !== null) setKept({ run: runKey, name: row });
  }, [runKey, row]);
  const current = flow?.key === runKey ? flow : null;
  usePanelPage({
    backlog: current ? (current.backlog?.name ?? current.epicBacklog ?? null) : (row ?? keptName(kept, runKey)),
    task: current?.backlog?.task ?? null,
    run: runKey,
    loaded: current !== null,
  });
}

function keptName(kept: { run: string; name: string } | null, runKey: string): string | null {
  return kept?.run === runKey ? kept.name : null;
}
