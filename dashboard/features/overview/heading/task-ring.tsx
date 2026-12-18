import type { ReactElement } from 'react';
import type { OverviewTaskCounts } from '@contract/api';
import Typography from '@mui/material/Typography';
import { Segments } from '../../../components/ui/progress/segments';

/** The milestone's tasks as one ring: merged, running and waiting, with the percent merged in its middle. */
export function TaskRing({ tasks }: { tasks: OverviewTaskCounts }): ReactElement {
  return (
    <Segments
      shape="ring"
      label="Tasks"
      segments={[
        { key: 'merged', value: tasks.merged, color: 'var(--chart-done)', label: 'merged' },
        { key: 'running', value: tasks.running, color: 'var(--chart-active)', label: 'running' },
        { key: 'waiting', value: tasks.waiting, color: 'divider', label: 'waiting' },
      ]}
    >
      <Typography component="p" sx={{ fontSize: '2.75rem', fontWeight: 600, lineHeight: 1, letterSpacing: '-0.03em' }}>
        {`${tasks.percent}%`}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {`${tasks.merged} of ${tasks.total} merged`}
      </Typography>
      <Typography variant="caption" color="text.secondary">{`${tasks.running} running`}</Typography>
    </Segments>
  );
}
