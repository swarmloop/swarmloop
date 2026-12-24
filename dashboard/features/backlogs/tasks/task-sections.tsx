import { useState, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { BacklogView } from '@contract/backlog/backlog';
import type { BacklogItemsPart } from '@contract/backlog/chat';
import { CardLabel } from '../../../components/ui/cards/card-label';
import { FigureCard } from '../../../components/ui/cards/figure-card';
import { boardGroups, taskGroupKey, type Task } from '../drag/milestone-groups';
import { useBoardOrder } from '../drag/use-board-order';
import { AddTaskButton } from '../task-editing/task-editor';
import { milestoneWord } from '../milestones/milestone-words';
import { sectionTasks, type TaskSelection } from './section-tasks';
import { TaskLine, type TaskLineProps } from './task-line';

const UP_NEXT_SHOWN = 3;
const MERGED_SHOWN = 5;

interface SectionProps {
  title: string;
  count: number;
  empty: string;
  /** What sits at the right of the title. */
  aside?: ReactNode;
  children: ReactNode;
}

function Section({ title, count, empty, aside, children }: SectionProps): ReactElement {
  return (
    <FigureCard component="section" aria-label={title} flush>
      <Box sx={{ px: 2, py: 1 }}>
        <CardLabel component="h3" aside={aside} count={count}>
          {title}
        </CardLabel>
      </Box>
      {count === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1, py: 1, borderTop: 1, borderColor: 'divider' }}>
          {empty}
        </Typography>
      ) : (
        <Box component="ul" sx={{ m: 0, p: 0 }}>
          {children}
        </Box>
      )}
    </FigureCard>
  );
}

function Fold({ hidden, label, onShow }: { hidden: number; label: string; onShow: () => void }): ReactElement | null {
  return hidden > 0 ? (
    <Box component="li" sx={{ listStyle: 'none', px: 1, borderTop: 1, borderColor: 'divider' }}>
      <Button size="small" onClick={onShow}>
        {label}
      </Button>
    </Box>
  ) : null;
}

interface TaskSectionsProps {
  view: BacklogView;
  owner: boolean;
  /** The milestone's number, 'items' for the tasks with no milestone, or 'all' for every task. */
  milestone: TaskSelection;
  onItems: (items: BacklogItemsPart) => void;
}

/** The Running, Up next and Merged cards of the tasks of the selection; All milestones names each row's milestone. */
export function TaskSections({ view, owner, milestone, onItems }: TaskSectionsProps): ReactElement {
  const [upNextAll, setUpNextAll] = useState(false);
  const [mergedAll, setMergedAll] = useState(false);
  const { drop, refusal } = useBoardOrder(view, onItems);
  const { running, upNext, merged } = sectionTasks(view, milestone);
  const groups = boardGroups(view);
  const placeOf = (task: Task): { group: string; index: number; count: number } => {
    const group = groups.find((item) => item.key === taskGroupKey(task.milestone));
    return {
      group: taskGroupKey(task.milestone),
      index: group?.tasks.findIndex((item) => item.slug === task.slug) ?? 0,
      count: group?.tasks.length ?? 1,
    };
  };
  const line = (task: Task, extra: Pick<TaskLineProps, 'place' | 'onDrop'> = {}): ReactElement => (
    <TaskLine
      key={task.key}
      view={view}
      task={task}
      owner={owner}
      onItems={onItems}
      milestone={milestone === 'all' ? milestoneWord(task.milestone) : undefined}
      {...extra}
    />
  );
  const upNextShown = upNextAll ? upNext : upNext.slice(0, UP_NEXT_SHOWN);
  const mergedShown = mergedAll ? merged : merged.slice(0, MERGED_SHOWN);
  return (
    <Box sx={{ display: 'grid', gap: 2, minWidth: 0 }}>
      <Section title="RUNNING" count={running.length} empty="Nothing is running.">
        {running.map((task) => line(task))}
      </Section>
      <Section
        title="UP NEXT"
        count={upNext.length}
        empty="No task waits. + Task adds one."
        aside={
          <>
            <Typography variant="caption" color="text.secondary">
              drag to change the order
            </Typography>
            <AddTaskButton view={view} milestone={typeof milestone === 'number' ? milestone : null} onItems={onItems} />
          </>
        }
      >
        {upNextShown.map((task) => line(task, { place: placeOf(task), onDrop: drop }))}
        <Fold
          hidden={upNext.length - upNextShown.length}
          label={`Show ${upNext.length - upNextShown.length} more`}
          onShow={() => setUpNextAll(true)}
        />
      </Section>
      {refusal !== '' ? (
        <Typography role="alert" variant="body2" color="error">
          {refusal}
        </Typography>
      ) : null}
      <Section title="MERGED" count={merged.length} empty="Nothing is merged yet.">
        {mergedShown.map((task) => line(task))}
        <Fold
          hidden={merged.length - mergedShown.length}
          label={`Show ${merged.length - mergedShown.length} more merged`}
          onShow={() => setMergedAll(true)}
        />
      </Section>
    </Box>
  );
}
