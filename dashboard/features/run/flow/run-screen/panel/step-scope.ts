import type { CheckCommandView, FlowView, StepView } from '@contract/api';
import { pipelineStepOf } from '@contract/steps/steps';
import { commandSummary, liveCommands, visitCommands } from '../../../check-commands';
import { visitFacts } from '../../step-detail/data';
import { newestFrom } from '@contract/reasons/newest-return';

/**
 * The status of the step's chip on the board. `idle` is kept only for a step the open relaunch runs again: a chip
 * that is idle for any other reason (a review that failed before any reviewer decided) says nothing of its visits.
 */
function boardStatusOf(flow: FlowView, step: string): string | undefined {
  const status = flow.phases.flatMap((phase) => phase.steps).find((item) => item.name === step)?.status;
  if (status !== 'idle') {
    return status;
  }
  const relaunched = (flow.relaunches ?? []).some((item) => item.open && item.steps.includes(pipelineStepOf(step)));
  return relaunched ? status : undefined;
}

type ReturnEdge = FlowView['returns'][number];

/** The returns that no later attempt has worked on; a worked-on return stays in the history of its attempt. */
function openReturns(flow: FlowView): ReturnEdge[] {
  return flow.returns.filter((edge) => !edge.workedOn);
}

/** The return the step sent, only while its chip reads `returned`: a step that went on is not shown as returned. */
function sentReturnOf(flow: FlowView, step: string, boardStatus: string | undefined): ReturnEdge | undefined {
  return boardStatus === 'returned' ? newestFrom(openReturns(flow), pipelineStepOf(step)) : undefined;
}

/**
 * The run's latest return to implement, the step it goes back to.
 * Only while the run works on implement, so a return that implement already answered is not told again.
 */
function incomingReturnOf(flow: FlowView, step: string): ReturnEdge | undefined {
  if (step !== 'implement' || flow.currentStep !== step) {
    return undefined;
  }
  return openReturns(flow)
    .filter((edge) => edge.words && edge.to === step)
    .sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))[0];
}

/** The step view the panel read, with what its tabs show of the shown visit. */
export interface LoadedStep {
  view: StepView;
  visit: StepView['visits'][number] | undefined;
  attempt: number;
  facts: ReturnType<typeof visitFacts>;
  /** The check commands of the shown visit, for the checks step. */
  commands: CheckCommandView[] | undefined;
  summary: ReturnType<typeof commandSummary> | undefined;
}

/** What the run says of a step apart from the step's own read. */
export interface RunFacts {
  /** The step is the one the run works on. */
  current: boolean;
  /** The return this step sent, or the latest one that came back to it: its words, reason and time, from the server. */
  sentBack?: ReturnEdge;
  /** True when `sentBack` came back to this step, so the card links to the step that sent it. */
  cameBack?: boolean;
  /** The status of the step's chip on the board. */
  boardStatus?: string;
}

/** The chosen step and its read, as the panel hands them to its tabs. `loaded` is null while the read is under way or failed. */
export interface StepScope {
  step: string;
  loaded: LoadedStep | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
  run: RunFacts;
}

/** What the tabs show of the step view: the shown visit, its facts and its check commands. */
export function loadedStepOf({
  flow,
  step,
  view,
  attempt,
  restartedAt,
  now,
  scope,
}: {
  flow: FlowView;
  step: string;
  view: StepView;
  attempt: number;
  restartedAt?: string;
  now: number;
  scope: RunFacts;
}): LoadedStep {
  const visit = view.visits[attempt];
  const facts = visitFacts({
    view,
    visit,
    attempt,
    restartedAt,
    boardStatus: scope.boardStatus,
    runStatus: scope.current ? flow.status : undefined,
    step,
    now,
    revision: flow.updatedAt,
  });
  const commands = view.commands ? visitCommands(liveCommands(view.commands, flow.checkCommands), visit) : undefined;
  return { view, visit, attempt, facts, commands, summary: commands ? commandSummary(commands, now) : undefined };
}

/** The facts of a step that come from the run and not from the step's own read. */
export function runFactsOf(flow: FlowView, step: string): RunFacts {
  const boardStatus = boardStatusOf(flow, step);
  const sent = sentReturnOf(flow, step, boardStatus);
  const incoming = sent ? undefined : incomingReturnOf(flow, step);
  return {
    current: pipelineStepOf(step) === flow.currentStep,
    sentBack: sent ?? incoming,
    cameBack: incoming !== undefined,
    boardStatus,
  };
}
