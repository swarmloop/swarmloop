import type { ReactElement } from 'react';
import type { OverviewMilestone } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { Segments } from '../../../../components/ui/progress/segments';
import { stepSegments } from '../../../../components/ui/progress/step-segments';
import { money } from '../../../../lib/format/format';
import { figureSx, tasksMergedWords } from '../format';
import { Placeholders } from '../sections/section-state';

function MilestoneBlock({ milestone }: { milestone: OverviewMilestone }): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Typography noWrap>{`${milestone.backlog} · ${milestone.title}`}</Typography>
      <Typography>
        <Box component="span" sx={figureSx}>{`${milestone.percent}%`}</Box>
        {` · ${tasksMergedWords(milestone.merged, milestone.total)}`}
      </Typography>
      <Segments
        shape="bar"
        segments={stepSegments({
          done: milestone.merged,
          running: milestone.running,
          waiting: milestone.waiting,
          blocked: milestone.blocked,
        })}
        label={tasksMergedWords(milestone.merged, milestone.total)}
      />
      <Typography variant="body2" color="text.secondary">
        {`${milestone.running} running · ${milestone.waiting} waiting`}
      </Typography>
      {milestone.blocked > 0 ? (
        <Typography variant="body2" color="error.main">
          {milestone.blocked === 1 ? '1 task is blocked' : `${milestone.blocked} tasks are blocked`}
        </Typography>
      ) : null}
      <Typography variant="body2">
        {`Spent on ${milestone.title} `}
        <Box component="span" sx={{ ...figureSx, color: 'secondary.main' }}>
          {money(milestone.cost.usd)}
        </Box>
      </Typography>
      {milestone.upNext.length > 0 ? (
        <Typography variant="body2" color="text.secondary">
          {`Up next: ${milestone.upNext.join(', ')}`}
        </Typography>
      ) : null}
    </Box>
  );
}

/** Where we are: the active milestone of each backlog. */
export function WhereWeAre({ milestones }: { milestones: OverviewMilestone[] | undefined }): ReactElement {
  return (
    <Box component="section" aria-label="Where we are" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="subtitle2" component="h2">
        Where we are
      </Typography>
      {milestones === undefined ? (
        <Placeholders count={2} height={176} testId="where-we-are-placeholder" grid={false} />
      ) : milestones.length === 0 ? (
        <Typography color="text.secondary">Nothing in progress</Typography>
      ) : (
        milestones.map((milestone) => (
          <MilestoneBlock key={`${milestone.backlog}/${milestone.number}`} milestone={milestone} />
        ))
      )}
    </Box>
  );
}
