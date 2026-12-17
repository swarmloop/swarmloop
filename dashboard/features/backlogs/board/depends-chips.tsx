import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import { settled } from '@contract/steps/subtask';
import type { Task } from '../drag/milestone-groups';

/** The tasks a task waits for, as chips: muted once that task is merged or skipped, amber while it is not. */
export function DependsChips({ depends, tasks }: { depends: string[]; tasks: Task[] }): ReactElement {
  const chips = depends.flatMap((slug) => tasks.find((task) => task.slug === slug) ?? []);
  return (
    <Box aria-label="Depends on" role="group" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
      {chips.map((task) => {
        const met = settled(task);
        return (
          <Box
            key={task.key}
            component="span"
            data-met={met}
            sx={{
              px: 0.75,
              fontSize: 12,
              lineHeight: '18px',
              borderRadius: 1,
              border: 1,
              overflowWrap: 'anywhere',
              color: met ? 'text.disabled' : 'warning.main',
              borderColor: met ? 'divider' : 'warning.main',
            }}
          >
            {task.slug}
          </Box>
        );
      })}
    </Box>
  );
}
