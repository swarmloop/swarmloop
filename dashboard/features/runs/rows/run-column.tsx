'use client';

import type { ReactElement } from 'react';
import type { RunSummary } from '@contract/api';
import { useActiveList, useSelectedBacklog } from '../../shell';
import { panelOrder } from '../panel-order';
import { RunList } from '../run-list';

/** The run list on the left: the active runs of the selected backlog, narrowed from the live bridge's own active list. */
export function RunColumn({
  now,
  error,
  onRetry,
  selected,
  onNew,
  newBlockedBy,
  onOpen,
  onRemove,
}: {
  now: number;
  error: string | null;
  onRetry: () => void;
  selected: string;
  onNew: () => void;
  newBlockedBy?: string;
  onOpen: (key: string) => void;
  onRemove: (run: RunSummary) => void;
}): ReactElement {
  const { runs, loaded } = useActiveList();
  const { name, backlogs } = useSelectedBacklog();
  const { tops, children: subtasks } = panelOrder(runs, name);
  const tasks = backlogs.find((entry) => entry.backlog === name)?.scope.all.tasks;
  return (
    <RunList
      tops={tops}
      subtasks={subtasks}
      backlog={name}
      planned={tasks?.waiting ?? null}
      done={tasks?.merged ?? null}
      selected={selected}
      now={now}
      loaded={loaded}
      error={error}
      onRetry={onRetry}
      onNew={onNew}
      newBlockedBy={newBlockedBy}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}
