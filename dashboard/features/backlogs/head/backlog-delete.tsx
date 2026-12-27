'use client';

import { type ReactElement, useState } from 'react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import Button from '@mui/material/Button';
import type { OverviewScope } from '@contract/api';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogChatView } from '@contract/backlog/chat';
import type { BacklogFiguresView } from '@contract/backlog/figures';
import { deleteBacklog } from '../../../lib/endpoints/backlog-endpoints';
import { backlogPath } from '../../../lib/endpoints/backlog-path';
import { money } from '../../../lib/format/format';
import { ConfirmDialog, defaultBacklog, useSidePanel } from '../../shell';
import { count } from './milestone-delete';

interface BacklogDeleteProps {
  view: BacklogView;
  /** The planner chat the page holds: its messages and the older ones it leaves out. */
  chat: BacklogChatView;
  /** The backlog's scope from the figures the page holds: its all-time totals and the runs at work. */
  scope: OverviewScope;
}

/** The runs at work now, said once they are more than none: they are stopped by the delete. */
function atWork(working: number): string {
  if (working === 0) return '';
  return ` ${count(working, 'run')} ${working === 1 ? 'is' : 'are'} at work now and will be stopped.`;
}

/** Delete for the owner of a backlog, through a confirm that counts what goes; the page then shows the default backlog, or the backlog list when none is left. */
export function BacklogDelete({ view, chat, scope }: BacklogDeleteProps): ReactElement {
  const client = useQueryClient();
  const router = useRouter();
  const { panel } = useSidePanel();
  const [asking, setAsking] = useState(false);
  const messages = chat.messages.length + chat.older;
  const body = `Deleting ${view.name} also deletes ${count(view.milestones.length, 'milestone')}, ${count(view.taskCount, 'task')} with their runs, the planner chat with ${count(messages, 'message')} and the ${money(scope.all.money.total.usd)} all-time cost in the totals.${atWork(scope.working.count)} Only swarmloop's own data on this machine is deleted; the repositories, branches and merge requests on the code host stay as they are. This cannot be undone.`;
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        sx={{ borderColor: 'divider' }}
        onClick={() => setAsking(true)}
      >
        Delete backlog
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Delete backlog ${view.name}?`}
        body={body}
        verb="Delete backlog"
        tone="danger"
        onConfirm={async () => {
          await deleteBacklog(view.name);
          // The page holds the list of the backlogs, so the refetch reaches its cache, where the default is read.
          await Promise.all([
            client.invalidateQueries({ queryKey: ['backlogs'] }),
            client.invalidateQueries({ queryKey: ['backlog-figures'] }),
          ]);
          const figures = client.getQueryData<BacklogFiguresView>(['backlog-figures']);
          const remaining = (figures?.backlogs ?? []).filter((item) => item.backlog !== view.name);
          const next = defaultBacklog(remaining);
          // A planner open on the deleted backlog moves to the default one in the same address,
          // so the panel carried to the new page does not name the deleted backlog again.
          const planner =
            panel?.kind === 'planner' && panel.backlog === view.name
              ? `?${new URLSearchParams({ planner: next ?? '' })}`
              : '';
          router.replace(`${next === null ? '/backlogs' : backlogPath(next)}${planner}` as Route);
        }}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
