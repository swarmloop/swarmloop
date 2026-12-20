import type { ReactElement } from 'react';
import type { FlowView } from '@contract/api';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import { skipTask } from '../../../../../lib/endpoints/endpoints';
import { TaskLayers } from '../task/layers';
import { noRetry, TabBody, TabSkeleton } from './tab-body';

/** The subtasks of a split run: the tasks line, the bar, the rows and the merge queue. Null for a run with no subtasks. */
export function SubtasksTab({
  flow,
  now,
  revision,
}: {
  flow: FlowView;
  now: number;
  /** The latest plan change: the tasks it added or changed are marked. */
  revision: PlanRevision | null;
}): ReactElement | null {
  return flow.tasks?.length ? (
    <TabBody loading={false} error={null} retry={noRetry} skeleton={<TabSkeleton label="Loading the subtasks" />}>
      <TaskLayers
        tasks={flow.tasks}
        now={now}
        revision={revision}
        epic={flow.epic}
        ownUsd={flow.metrics.usd}
        eta={flow.eta}
        mergeQueue={flow.mergeQueue}
        onSkip={(taskId) => skipTask(flow.key, taskId)}
      />
    </TabBody>
  ) : null;
}
