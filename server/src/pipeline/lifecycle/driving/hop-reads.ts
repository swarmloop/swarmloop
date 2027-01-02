import type { AppConfig } from '../../../config/env/env';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity, StepStatEntity } from '../../../history/entities';
import type { PipelineResult, StepOptions } from '../../../core/errors/pipeline-result';
import {
  autoContinues,
  continues,
  countedVisits,
  failedLaunches,
  lastVisitStatus,
  loopMark,
  returnedVisits,
} from '../../../core/errors/pipeline-result';
import { REASON } from '../../../contract/states/run-state';
import { isSubtask } from '../../../contract/steps/subtask';
import type { StepName } from '../../../contract/steps/steps';
import { storedState } from '../../../history/run-state';
import type { ChainRefusal } from '../../../steps/shared/agent-start/start-refused';
import { answerErrorsFrom } from '../../../steps/shared/questions/stored-answer-errors';
import type { PlannerTurns } from '../../planner/turns';
import type { RunGuards } from '../run-guards';
import type { HopGate } from './hop-gate';
import type { HopRun } from './hop-run';
import type { HopStats } from './hop-stats';

/** What follows a step that ran: the end of the drive, a turn again (after a rebase, or a relaunch with its failed count), or the next step. */
type NextHop = { end: PipelineResult } | { again: StepOptions; rebase?: true; launches?: number } | { next: StepName };

/** The options of every hop after the first: the driver itself asks for the start. */
export const FOLLOWING: StepOptions = { auto: true, startBy: 'machine' };

/** The run waits with the reason that its step asked the planner. */
function asksPlanner(run: RunEntity): boolean {
  return run.status === 'waiting' && storedState(run).reason?.code === REASON.asksPlanner;
}

/** What the drive reads between two steps of a run: whether it waits, what comes next and what the last answer got wrong. */
export class HopReads {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    private readonly guards: RunGuards,
    private readonly gate: HopGate,
    private readonly turns?: PlannerTurns,
  ) {}

  /** True while a question waits. A subtask goes on past what it handed up in a message; it stops only while it waits for the planner. */
  async waitsOnQuestion(key: string, hop: HopRun): Promise<boolean> {
    if (!(await this.turns?.hasQuestion(key))) return false;
    const run = await hop.fresh();
    return !run || !isSubtask(run) || asksPlanner(run);
  }

  /** True while the step waits for the planner of its own run, which has a question of the step in its plan chat to take. */
  private async waitsForPlanner(run: RunEntity | null, step: StepName, key: string): Promise<boolean> {
    if (!run || run.currentStep !== step || !asksPlanner(run)) return false;
    return !this.turns || (await this.turns.hasQuestion(key));
  }

  /**
   * What the drive does after a step ran: ask the chain when the door refused a start of the step for the same input,
   * start the step again, go on to the next step, or end with the step's result.
   */
  async nextHop(
    step: StepName,
    key: string,
    result: PipelineResult,
    stepOptions: StepOptions,
    refusal: ChainRefusal | null,
    hop: HopRun,
    held: HopStats,
  ): Promise<NextHop> {
    const run = await hop.fresh();
    if (refusal && run?.status === 'waiting' && storedState(run).reason?.code === REASON.sameInput) {
      const asked = await this.gate.askChain(key, refusal, hop);
      return 'again' in asked ? asked : { end: { exitCode: 0, message: asked.message } };
    }
    const mark = loopMark(await this.documents.latestBody(key, 'loop_mark'));
    const stats = run ? await held.of(run.id) : [];
    const env = this.config.env;
    if (await this.waitsForPlanner(run, step, key)) {
      // The next hop takes the question to the planner; the step goes on with its answer. A question only the backlog's planner holds is not in the run's plan chat: the drive ends.
      return { again: FOLLOWING };
    }
    if (result.resume && run?.status === 'waiting' && run.currentStep === step) {
      return { again: FOLLOWING, rebase: true };
    }
    const launches = failedLaunches(stats, step, mark);
    if (run?.status === 'failed' && run.currentStep === step && step !== 'done' && launches < env.MAX_LAUNCHES) {
      return { again: { ...stepOptions, ...FOLLOWING }, launches };
    }
    return this.following(step, run, stats, mark, result);
  }

  /** The step after a finished one, or the end of the drive; a run that has gone round too often is blocked on it. */
  private async following(
    step: StepName,
    run: RunEntity | null,
    stats: StepStatEntity[],
    mark: number,
    result: PipelineResult,
  ): Promise<{ end: PipelineResult } | { next: StepName }> {
    const lastVisit = lastVisitStatus(stats, step);
    const next = continues(step, run, lastVisit);
    const visits = next ? countedVisits(stats, next, mark) : 0;
    const max = this.config.env.MAX_RETURNS;
    const following = autoContinues(step, run, visits, max, lastVisit);
    const sent = step === 'commit' && lastVisit === 'returned' ? returnedVisits(stats, step, mark) : 0;
    if (following && sent < max) return { next: following };
    if (next && run) {
      const words =
        sent >= max ? `commit sent work back ${sent} times (MAX_RETURNS)` : `${next} ran ${visits} times (MAX_RETURNS)`;
      await this.guards.block(run, next, REASON.loopLimit, words);
    }
    return { end: result };
  }

  /** The drive ends with the result of its last turn, and the run waits on the step that would run again once too often. */
  async blockRepeat(step: StepName, hop: HopRun, result: PipelineResult): Promise<PipelineResult> {
    const run = await hop.fresh();
    const max = this.config.env.MAX_RETURNS;
    if (run) await this.guards.block(run, step, REASON.loopLimit, `${step} ran ${max} times in a row (MAX_RETURNS)`);
    return result;
  }

  /** The errors of the answer the step's latest visit failed on. A later visit that did not fail leaves none. */
  async answerErrorsOf(name: StepName, hop: HopRun, held: HopStats): Promise<string[] | undefined> {
    const run = await hop.row();
    return run ? answerErrorsFrom({ documents: this.documents }, await held.of(run.id), run.id, name) : undefined;
  }
}
