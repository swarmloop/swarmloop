import type { PipelineResult, StepOptions } from '../../core/errors/pipeline-result';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { HostUnavailable } from '../../core/errors/swarmloop-error';
import { isHostOutage } from '../../core/errors/swarmloop-error';
import { REASON } from '../../contract/states/run-state';
import type { StepName } from '../../contract/steps/steps';
import type { RunRepository } from '../../history/runs/run.repository';
import type { AgentDoor } from '../../steps/shared/agent-start/agent-door';
import type { ChainRefusal } from '../../steps/shared/agent-start/start-refused';
import type { HopGate } from '../lifecycle/driving/hop-gate';
import type { HopRun } from '../lifecycle/driving/hop-run';
import type { PlannerTurns } from './turns';

/** What the pass leaves the drive: the step to go on from, the options of a start a planner made possible, or the end. */
type TurnPassResult = { step: StepName } | { again: StepOptions } | { message: string } | null;

/**
 * Between two steps, the planner takes what waits for it, one turn at a time in the order it came: a person's message,
 * the question of a step that waits for the answer, and a stop of a run it holds. A plan a message changed goes to plan-improve, and the flow
 * goes on from there as after any return. Otherwise the run goes on as it was. An answer or a stop turn the door refuses
 * for the same input leaves the run waiting and asks the planners' chain one level above the planner whose turn was
 * refused. A question turn the door refuses is escalated by its turn itself, so it does not go up the chain.
 */
export class PlannerTurnPass {
  constructor(
    private readonly runs: RunRepository,
    private readonly turns: PlannerTurns | undefined,
    private readonly door: AgentDoor,
    private readonly gate: HopGate,
    private readonly planStep: (key: string) => Promise<PipelineResult>,
  ) {}

  async run(key: string, declined: Set<string>, hop: HopRun): Promise<TurnPassResult> {
    const run = await hop.row();
    const turns = this.turns;
    if (!run || !turns) return null;
    // An escalation the plan step's own visit wrote waits at the step the drive would run next.
    if (await turns.raise(run)) return null;
    for (let next = await turns.next(run, declined); next; next = await turns.next(run, declined)) {
      if (next === 'question' || next === 'answer' || next === 'stop') {
        this.door.takeRefusal(key);
        try {
          if (next === 'question') await turns.answer(key, declined);
          else if (next === 'answer') await turns.settle(key, declined);
          else await turns.hold(key, declined, (send) => turns.background(send));
        } catch (error) {
          if (isHostOutage(error)) return this.hostDown(error, hop);
          throw error;
        }
        const refusal = this.door.takeRefusal(key);
        if (refusal && next !== 'question') return this.refused(key, refusal, hop);
        continue;
      }
      const outcome = await turns.take(key, () => this.planStep(key), declined);
      if (outcome === 'none') return null;
      if (outcome === 'changed') {
        const fresh = await hop.fresh();
        if (fresh) await this.runs.release(fresh, { status: 'waiting', currentStep: 'plan-improve' });
        // A reply that escalates leaves the run waiting for the answer, not on its way to plan-improve.
        if (await turns.raise(run)) return null;
        return { step: 'plan-improve' };
      }
      if (await turns.raise(run)) return null;
    }
    return null;
  }

  /** The model host did not answer: the run waits for its next try, the question stays pending for the host resume. */
  private async hostDown(error: HostUnavailable, hop: HopRun): Promise<TurnPassResult> {
    const run = await hop.fresh();
    if (run?.status === 'waiting') {
      await this.runs.release(run, {
        status: 'waiting',
        reason: { code: ERROR_CODES.HOST_UNAVAILABLE, message: error.message, retryAt: error.retryAt },
        stepStartedAt: null,
      });
    }
    return { message: error.message };
  }

  /** The run waits with the same-input reason, and the chain is asked at the refusal's level. */
  private async refused(key: string, refusal: ChainRefusal, hop: HopRun): Promise<TurnPassResult> {
    const run = await hop.fresh();
    if (run?.status === 'waiting') {
      await this.runs.release(run, {
        status: 'waiting',
        reason: { code: REASON.sameInput, message: refusal.message },
        stepStartedAt: null,
      });
    }
    return this.gate.askChain(key, refusal, hop);
  }
}
