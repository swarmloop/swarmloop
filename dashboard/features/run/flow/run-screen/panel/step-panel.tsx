import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { FlowView, StepView } from '@contract/api';
import { resumeEffect } from '@contract/states/state-words';
import { heldByPlanner, movesOnlyByPerson, waitOf } from '@contract/states/waits';
import { isReviewStep, pipelineStepOf } from '@contract/steps/steps';
import { resumeLabel, resumeTip } from '../../../../../lib/ci-infra';
import { runViewOf, type RunTab } from '../../../../../lib/view-paths';
import { useViewUrl } from '../../../../../lib/view-url';
import { stepLabel } from '../../../status/phases';
import { useStep } from '../../../use-step';
import { StepHeader } from '../../step-detail/heading/step-header';
import { BriefTab } from './brief-tab';
import { OutputTab } from './output-tab';
import { openingTab } from './opening';
import { PlannerTab } from './planner-tab';
import { StatusTab } from './status-tab';
import { loadedStepOf, runFactsOf, type StepScope } from './step-scope';
import { SubtasksTab } from './subtasks-tab';
import { TabBar } from './tab-bar';

interface PanelProps {
  flow: FlowView;
  /** The chosen step; null for a run with none. */
  selected: string | null;
  /** The step's chip on the board. */
  chip: { attempts?: number } | undefined;
  now: number;
  /** The tab the URL names. */
  urlTab: RunTab | null;
  onTab: (tab: RunTab) => void;
  onReplay: (step: string) => void;
  onResume: () => void;
  /** Skips a subtask of a split run; the confirm waits for the answer. */
  onSkip: (taskId: string) => Promise<void>;
  onChange: (flow: FlowView) => void;
  /** The body of the Brief & plan tab, drawn by the page. */
  brief?: (flow: FlowView) => ReactNode;
}

interface Frame extends PanelProps {
  tab: RunTab;
  opened: ReadonlySet<RunTab>;
  outputCount: number | null;
  setOutputCount: (count: number | null) => void;
  scope: StepScope | null;
}

/** The header of the chosen step: its name and state, its attempts as buttons and its figures on one line. */
function PanelHeader({ flow, scope, chip, onReplay, onResume }: Frame): ReactElement | null {
  if (!scope) {
    return null;
  }
  const { loaded, step } = scope;
  if (!loaded) {
    return <Typography>{stepLabel(step)}</Typography>;
  }
  const status = scope.run.current ? flow.status : undefined;
  const code = flow.stateReason?.code;
  // Resume is the main button only when no planner holds the run and nothing but the person moves it: a wait on a person, or a stop that has no wait of its own. A held run has Resume in the step menu.
  const resumeMain = !heldByPlanner(flow.state, flow.stateReason) && (waitOf(code) === null || movesOnlyByPerson(code));
  // A finished visit that waited offers Replay while the run works on; any other visit only when the run is not running.
  const replayable =
    step !== 'code-review' &&
    !isReviewStep(step) &&
    (flow.status !== 'running' || loaded.facts.waited) &&
    flow.actions.includes('replay');
  return (
    <StepHeader
      step={step}
      runStatus={status}
      onReplay={replayable ? () => onReplay(pipelineStepOf(step)) : undefined}
      onResume={scope.run.current && flow.actions.includes('resume') ? onResume : undefined}
      resumeLabel={resumeLabel(code)}
      resumeTip={resumeTip(code)}
      resumeMain={resumeMain}
      resumeEffect={resumeEffect(code)}
      view={loaded.view}
      attempt={loaded.attempt}
      runKey={flow.key}
      attempts={chip?.attempts ?? 0}
      visit={loaded.visit}
      label={loaded.facts.label}
      waited={loaded.facts.waited}
      shownDuration={loaded.facts.shownDuration}
      shownAttempt={loaded.facts.shownAttempt}
      commands={loaded.summary}
      preparing={flow.status === 'running' && scope.run.current && !loaded.visit}
    />
  );
}

/** The body of one tab. A body is drawn only once its tab has been opened. */
function bodyOf(tab: RunTab, frame: Frame): ReactNode {
  const { flow, scope, now } = frame;
  switch (tab) {
    case 'subtasks':
      return (
        <SubtasksTab
          flow={flow}
          now={now}
          revision={scope?.step === 'plan' ? (flow.planRevision ?? null) : null}
          onSkip={frame.onSkip}
        />
      );
    case 'status':
      return <StatusTab flow={flow} scope={scope} now={now} />;
    case 'output':
      return <OutputTab flow={flow} scope={scope} now={now} onCount={frame.setOutputCount} />;
    case 'planner':
      return <PlannerTab flow={flow} onResume={frame.onResume} onChange={frame.onChange} />;
    case 'brief':
      return <BriefTab flow={flow} brief={frame.brief} />;
  }
}

const TABS: RunTab[] = ['subtasks', 'status', 'output', 'planner', 'brief'];

function PanelFrame(frame: Frame): ReactElement {
  const { flow, tab, opened } = frame;
  return (
    <Paper sx={{ mt: 3, p: 2.5, border: 1, borderColor: 'divider', minWidth: 0, width: '100%' }}>
      <PanelHeader {...frame} />
      <TabBar flow={flow} tab={tab} outputCount={frame.outputCount} onTab={frame.onTab} />
      {TABS.map((id) => (
        // The 16 px under the tabs is set here, so the first part of every body gives up its own top space.
        <Box key={id} role="tabpanel" hidden={tab !== id} sx={{ minWidth: 0, pt: 2, '& > :first-child': { mt: 0 } }}>
          {opened.has(id) || tab === id ? bodyOf(id, frame) : null}
        </Box>
      ))}
    </Paper>
  );
}

/** What the step read of `useStep` gives the panel. */
interface StepRead {
  step: string;
  view: StepView | null;
  attempt: number;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/** Reads the chosen step once and hands the read up, so the frame and its tab bodies stay the same whether or not a step is chosen. */
function StepReader({
  runKey,
  step,
  onRead,
}: {
  runKey: string;
  step: string;
  onRead: (read: StepRead | null) => void;
}): null {
  const { pathname } = useViewUrl();
  const pathView = runViewOf(pathname);
  const read = useStep(runKey, step, pathView.step === step ? pathView.attempt : null);
  const { view, attempt, loading, error, retry } = read;
  useEffect(() => {
    onRead({ step, view, attempt, loading, error, retry });
    // retry is rebuilt on every render and only calls stable setters, so the latest one is not needed to keep the read current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, view, attempt, loading, error, onRead]);
  useEffect(() => () => onRead(null), [onRead]);
  return null;
}

/**
 * The panel of the chosen step: its header, the tab bar and the tab bodies, the full width of the page. Key it by the run
 * key. A body is drawn when its tab is first opened and stays drawn, hidden, while the run's page is open, also when the
 * run has no chosen step any more.
 */
export function StepPanel(props: PanelProps): ReactElement {
  const { flow, selected, urlTab, now } = props;
  const [opening] = useState(() => openingTab(flow, null));
  const wanted = urlTab ?? opening;
  const tab = wanted === 'subtasks' && !flow.tasks?.length ? 'status' : wanted;
  const [opened, setOpened] = useState<ReadonlySet<RunTab>>(new Set());
  const [outputCount, setOutputCount] = useState<number | null>(null);
  const [read, setRead] = useState<StepRead | null>(null);
  useEffect(() => setOpened((held) => (held.has(tab) ? held : new Set(held).add(tab))), [tab]);
  let scope: StepScope | null = null;
  if (selected) {
    const run = runFactsOf(flow, selected);
    const mine = read?.step === selected ? read : null;
    const loaded = mine?.view
      ? loadedStepOf({
          flow,
          view: mine.view,
          attempt: mine.attempt,
          now,
          scope: run,
        })
      : null;
    scope = {
      step: selected,
      loaded,
      loading: mine ? mine.loading : true,
      error: mine?.error ?? null,
      retry: mine?.retry ?? (() => undefined),
      run,
    };
  }
  return (
    <>
      {selected ? <StepReader key={selected} runKey={flow.key} step={selected} onRead={setRead} /> : null}
      <PanelFrame
        {...props}
        tab={tab}
        opened={opened}
        outputCount={outputCount}
        setOutputCount={setOutputCount}
        scope={scope}
      />
    </>
  );
}
