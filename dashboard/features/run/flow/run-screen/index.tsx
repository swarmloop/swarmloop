'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { usePhone } from '../../../../lib/appearance/use-phone';
import { useDocumentTitle } from '../../../../lib/appearance/document-title';
import { usePanelPage } from '../../../shell';
import { useRunFlow } from '../../use-run-flow';
import { expandReviewPhases } from '../../status/phases';
import { FlowBoard } from '../board';
import { GitAuthBanner } from '../git-auth-banner';
import { LimitBanner } from '../limit-banner';
import { ConversationColumn } from '../../conversation/column';
import { useWideConversation } from '../../conversation/layout/use-wide-conversation';
import { latestRevision } from '../../conversation/entries/revision-marks';
import { RunDialogs } from './run-dialogs';
import { RunHeader } from './header/run-header';
import { MissingFlow, ParentLink, ReplayDialog, StepPane, replayFacts, taskLayers } from './parts';

export function RunScreen({ runKey }: { runKey: string }): ReactElement {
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
    reload,
    applyWaiting,
    stopRun,
    rebaseRun,
    startReplay,
    resumeRun,
  } = useRunFlow(runKey);

  const [wide, setWide] = useWideConversation();
  const sideBySide = !usePhone();
  useDocumentTitle(flow?.title ?? null);
  usePanelPage({ backlog: flow?.backlog?.name ?? null, task: flow?.backlog?.task ?? null });

  if (!flow) {
    return <MissingFlow error={error} reload={reload} />;
  }

  const phases = expandReviewPhases(flow.phases);
  const chip = phases.flatMap((phase) => phase.steps).find((step) => step.name === selected);
  const { runningElsewhere, choice } = replayFacts(flow, replay);
  const revision = latestRevision(flow.conversation?.revisions);
  const planWindow = selected === 'plan';
  const tasks = taskLayers(flow, now, planWindow ? revision : null);
  const summary = flow.status === 'done' && selected === null;
  const chooseStep = (name: string): void => {
    setWide(false);
    selectStep(name);
  };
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
        onOpenRequirements={() => chooseStep('requirements')}
      />
      {error ? (
        <Typography color="error" variant="body2" sx={{ mt: 1 }}>
          {error}
        </Typography>
      ) : null}
      <FlowBoard
        phases={phases}
        returns={flow.returns}
        selected={selected}
        onSelect={chooseStep}
        checkCommands={flow.checkCommands}
        stateReason={flow.stateReason ?? null}
      />
      {summary ? null : tasks}
      <Box
        data-testid="step-row"
        sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 2, alignItems: 'flex-start' }}
      >
        {wide && sideBySide ? null : (
          <StepPane
            flow={flow}
            tasks={tasks}
            summary={summary}
            selected={selected}
            chip={chip}
            now={now}
            planRevision={planWindow ? revision : undefined}
            onReplay={setReplay}
            onResume={resumeRun}
          />
        )}
        <ConversationColumn flow={flow} onResume={resumeRun} onChange={applyWaiting} wide={wide} onWide={setWide} />
      </Box>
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
