import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { FlowView, VisitView } from '@contract/api';
import { duration } from '../../../../../lib/format/format';
import { tabWords } from '../../../../../lib/view-paths';
import { useViewUrl } from '../../../../../lib/view-url';
import { CheckCommands } from '../../step-detail/check-commands';
import { StepChart } from '../../step-detail/step-chart';
import { StepNotice } from '../../step-detail/step-notice';
import { WaitCard } from '../../step-detail/wait-card';
import { StepImages } from '../../step-detail/images/step-images';
import { StepLoading } from '../../step-detail/parts';
import { FinishedSummary } from '../header/finished-summary';
import { ChecksSummary } from './checks-summary';
import { TabBody } from './tab-body';
import type { StepScope } from './step-scope';

/** The command a live step runs now, how long it has run, and the link to Output where its lines are. */
function NowLine({ running, now }: { running: NonNullable<VisitView['now']>; now: number }): ReactElement {
  const { go } = useViewUrl();
  return (
    <Box
      sx={{
        mt: 2,
        px: 2,
        py: 1.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        minWidth: 0,
      }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'var(--chart-active)', flexShrink: 0 }}
      />
      <Typography color="text.secondary" sx={{ fontSize: 13 }}>
        Now
      </Typography>
      <Typography noWrap sx={{ fontFamily: 'var(--font-mono)', fontSize: 13, flex: '1 1 auto', minWidth: 0 }}>
        {running.command}
      </Typography>
      <Typography color="text.secondary" sx={{ fontFamily: 'var(--font-mono)', fontSize: 13, flexShrink: 0 }}>
        {duration(Math.max(0, now - Date.parse(running.since)))}
      </Typography>
      <Link
        component="button"
        type="button"
        onClick={() => go({ words: tabWords('output') })}
        sx={{ flexShrink: 0, fontSize: 13 }}
      >
        Output →
      </Link>
    </Box>
  );
}

/** Why the step came back, what it runs now, its images, its check commands and its resources. It reads only the step view and its watch. */
export function StatusTab({
  flow,
  scope,
  now,
  restartedAt,
}: {
  flow: FlowView;
  /** The chosen step; null when the run has none, as a finished run. */
  scope: StepScope | null;
  now: number;
  /** When the server restarted while this step's agent kept running; set only during that wait. */
  restartedAt?: string;
}): ReactElement | null {
  if (!scope) {
    return flow.status === 'done' ? <FinishedSummary flow={flow} /> : null;
  }
  const { loaded } = scope;
  return (
    <TabBody loading={scope.loading} error={scope.error} retry={scope.retry} skeleton={<StepLoading />}>
      {loaded ? (
        <>
          <StepNotice
            runKey={flow.key}
            sentBack={scope.run.sentBack}
            cameBack={scope.run.cameBack}
            restartedAt={loaded.facts.restartWait ? restartedAt : undefined}
            interruption={loaded.visit?.interruption}
          />
          {scope.run.current && !scope.run.sentBack ? <WaitCard flow={flow} /> : null}
          {loaded.visit?.now ? <NowLine running={loaded.visit.now} now={now} /> : null}
          {loaded.commands ? (
            <>
              <ChecksSummary commands={loaded.commands} preparedMs={loaded.visit?.preparedMs} now={now} />
              <CheckCommands
                runKey={flow.key}
                files={flow.files}
                commands={loaded.commands}
                visit={loaded.visit}
                now={now}
              />
            </>
          ) : null}
          <StepImages files={flow.files} step={scope.step} />
          <StepChart
            visit={loaded.visit}
            total={loaded.commands !== undefined}
            restarted={loaded.facts.restartWait}
            filesRemoved={loaded.view.filesRemoved}
          />
        </>
      ) : null}
    </TabBody>
  );
}
