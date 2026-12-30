'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import { useDocumentTitle } from '../../../../lib/appearance/document-title';
import { briefTabWords } from '../../../../lib/view-paths';
import { useViewUrl } from '../../../../lib/view-url';
import { usePageBacklog } from '../../use-page-backlog';
import { useRunFlow } from '../../use-run-flow';
import { expandReviewPhases } from '../../status/phases';
import { FlowBoard } from '../board';
import { RobotStrip } from '../strip';
import { GitAuthBanner } from '../git-auth-banner';
import { LimitBanner } from '../limit-banner';
import { RunDialogs } from './run-dialogs';
import { RunHeader } from './header/run-header';
import { StepPanel } from './panel/step-panel';
import { MissingFlow, ParentLink, ReplayDialog, replayFacts } from './parts';

export function RunScreen({ runKey, brief }: { runKey: string; brief?: (flow: FlowView) => ReactNode }): ReactElement {
  const {
    flow,
    setFlow,
    error,
    confirmStop,
    setConfirmStop,
    replay,
    setReplay,
    pending,
    setPending,
    selected,
    now,
    openMs,
    selectStep,
    tab,
    selectTab,
    reload,
    applyWaiting,
    stopRun,
    rebaseRun,
    startReplay,
    resumeRun,
    skipTask,
    notice,
    commandError,
  } = useRunFlow(runKey);

  const { go } = useViewUrl();
  useDocumentTitle(flow?.title ?? null);
  usePageBacklog(runKey, flow);

  if (!flow) {
    return <MissingFlow error={error} reload={reload} />;
  }

  const phases = expandReviewPhases(flow.phases);
  const chip = phases.flatMap((phase) => phase.steps).find((step) => step.name === selected);
  const { runningElsewhere, choice } = replayFacts(flow, replay);

  return (
    <Box sx={{ minWidth: 0 }}>
      {flow.parentKey ? <ParentLink parentKey={flow.parentKey} /> : null}
      <LimitBanner flow={flow} />
      <GitAuthBanner flow={flow} />
      <RunHeader
        flow={flow}
        openMs={openMs}
        now={now}
        onRebase={rebaseRun}
        onStop={() => setConfirmStop(true)}
        onOpenRequirements={() => go({ words: briefTabWords() })}
      />
      {notice ? (
        <Typography variant="body2" sx={{ mt: 1 }}>
          {notice}
        </Typography>
      ) : null}
      {error ? (
        <Typography color="error" variant="body2" sx={{ mt: 1 }}>
          {error}
        </Typography>
      ) : null}
      {commandError ? (
        <Typography color="error" variant="body2" role="alert" sx={{ mt: 1 }}>
          {commandError}
        </Typography>
      ) : null}
      <FlowBoard
        phases={phases}
        returns={flow.returns}
        selected={selected}
        onSelect={selectStep}
        checkCommands={flow.checkCommands}
        stateReason={flow.stateReason ?? null}
      />
      <RobotStrip flow={flow} />
      <StepPanel
        key={flow.key}
        flow={flow}
        selected={selected}
        chip={chip}
        now={now}
        urlTab={tab}
        onTab={selectTab}
        onReplay={setReplay}
        onResume={resumeRun}
        onSkip={skipTask}
        onChange={applyWaiting}
        brief={brief}
      />
      <ReplayDialog
        flow={flow}
        replay={replay}
        pending={pending}
        choice={choice}
        setFlow={setFlow}
        setReplay={setReplay}
        setPending={setPending}
      />
      <RunDialogs
        flow={flow}
        confirmStop={confirmStop}
        setConfirmStop={setConfirmStop}
        pending={pending}
        setPending={setPending}
        replay={replay}
        runningElsewhere={runningElsewhere}
        stopRun={stopRun}
        startReplay={startReplay}
      />
    </Box>
  );
}
