import type { ReactElement } from 'react';
import type { OverviewTaskCounts } from '@contract/api';
import Typography from '@mui/material/Typography';
import { figureSx } from '../figure-style';
import { Segments } from '../../../components/ui/progress/segments';

/** The milestone's tasks as one ring: merged, running and waiting, with the percent merged in its middle. */
export function TaskRing({ tasks }: { tasks: OverviewTaskCounts }): ReactElement {
  return (
    <Segments
      shape="ring"
      label="Tasks"
      segments={[
        { key: 'merged', value: tasks.merged, color: 'success.main', label: 'merged' },
        { key: 'running', value: tasks.running, color: 'var(--chart-active)', label: 'running' },
        { key: 'waiting', value: tasks.waiting, color: 'action.disabled', label: 'waiting' },
      ]}
    >
      <Typography variant="h4" component="p" sx={figureSx}>
        {`${tasks.percent}%`}
      </Typography>
      <Typography variant="body2">{`${tasks.merged} of ${tasks.total} merged`}</Typography>
      <Typography variant="body2" color="text.secondary">{`${tasks.running} running`}</Typography>
    </Segments>
  );
}
