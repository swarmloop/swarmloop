import { useRef, useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import { usePhone } from '../../../lib/appearance/use-phone';
import { AddTaskButton } from '../task-editing/task-editor';
import { CompactBoardProvider, useWidthOf } from './compact-layout';
import { boardGroups, type BoardGroup } from '../drag/milestone-groups';
import { ItemsHeader, MilestoneHeader, type MilestonePlace } from './milestone-header';
import { ROW_COLUMNS, ROW_GAP, ROW_PADDING, ROW_WIDTH } from './task-cells';
import { TaskCard } from './task-card';
import { TaskRow } from './task-row';
import { useBoardOrder } from '../drag/use-board-order';

const COLUMNS = ['', '#', 'Id', 'Title', 'State', 'Depends on', 'Covers', 'Cost', 'Time', ''];

/** The place of each queued and proposed milestone among those of its status, by group key. */
function milestonePlaces(groups: BoardGroup[]): Map<string, MilestonePlace> {
  const places = new Map<string, MilestonePlace>();
  for (const status of ['queued', 'proposed'] as const) {
    const own = groups.filter((group) => group.milestone?.status === status);
    own.forEach((group, index) => places.set(group.key, { group: `milestones:${status}`, index, count: own.length }));
  }
  return places;
}

function ColumnNames(): ReactElement {
  return (
    <Box
      aria-hidden="true"
      sx={{
        display: 'grid',
        gridTemplateColumns: ROW_COLUMNS,
        columnGap: `${ROW_GAP}px`,
        px: `${ROW_PADDING}px`,
        py: 0.5,
        color: 'text.secondary',
      }}
    >
      {COLUMNS.map((name, index) => (
        <Typography key={index} variant="caption">
          {name}
        </Typography>
      ))}
    </Box>
  );
}

interface BoardTableProps {
  view: BacklogView;
  owner: boolean;
  onView: (view: BacklogView) => void;
}

/** The backlog as one table grouped by milestone: a header per group, a row (a card on a phone) per task, and the drops. */
export function BoardTable({ view, owner, onView }: BoardTableProps): ReactElement {
  const phone = usePhone();
  const { drop, refusal } = useBoardOrder(view, onView);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const groups = boardGroups(view);
  const places = milestonePlaces(groups);
  const box = useRef<HTMLElement>(null);
  const width = useWidthOf(box);
  // The board's own column can be narrower than a row even on a wide screen, when a panel is open beside it.
  const compact = phone || (width !== null && width < ROW_WIDTH);
  const Item = compact ? TaskCard : TaskRow;
  return (
    <CompactBoardProvider value={compact}>
      <Box component="section" aria-label="Board" ref={box} sx={{ minWidth: 0 }}>
        {compact ? null : <ColumnNames />}
        {groups.map((group) => {
          const folded = toggled[group.key] ?? group.folded;
          const onToggle = (): void => setToggled({ ...toggled, [group.key]: !folded });
          return (
            <Box
              key={group.key}
              component="section"
              aria-label={group.milestone ? `M${group.milestone.number} · ${group.milestone.title}` : 'Backlog items'}
              sx={{ minWidth: 0 }}
            >
              {group.milestone ? (
                <MilestoneHeader
                  view={view}
                  milestone={group.milestone}
                  owner={owner}
                  folded={folded}
                  onToggle={onToggle}
                  onView={onView}
                  place={places.get(group.key) ?? null}
                  onDrop={drop}
                />
              ) : (
                <ItemsHeader count={group.tasks.length} folded={folded} onToggle={onToggle} />
              )}
              {folded ? null : (
                <>
                  <Box component="ul" sx={{ m: 0, p: 0 }}>
                    {group.tasks.length === 0 ? (
                      <Box
                        component="li"
                        data-drag-group={group.key}
                        data-drag-index={0}
                        sx={{ listStyle: 'none', minHeight: 32, px: 1, py: 0.5, color: 'text.secondary' }}
                      >
                        <Typography variant="caption">No tasks</Typography>
                      </Box>
                    ) : (
                      group.tasks.map((task, index) => (
                        <Item
                          key={task.key}
                          view={view}
                          task={task}
                          place={{ group: group.key, index, count: group.tasks.length }}
                          owner={owner}
                          onView={onView}
                          onDrop={drop}
                        />
                      ))
                    )}
                  </Box>
                  {group.milestone?.status === 'accepted' ? null : (
                    <Box sx={{ px: 1 }}>
                      <AddTaskButton view={view} milestone={group.milestone?.number ?? null} onView={onView} />
                    </Box>
                  )}
                </>
              )}
            </Box>
          );
        })}
        {refusal !== '' ? (
          <Typography role="alert" variant="body2" color="error" sx={{ mt: 1 }}>
            {refusal}
          </Typography>
        ) : null}
      </Box>
    </CompactBoardProvider>
  );
}
