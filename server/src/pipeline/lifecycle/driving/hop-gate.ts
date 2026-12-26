import type { StepName } from '../../../contract/steps/steps';
import type { StepOptions } from '../../../core/errors/pipeline-result';
import { ERROR_CODES } from '../../../contract/reasons/error-codes';
import { isHostOutage } from '../../../core/errors/swarmloop-error';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { AdmittedStart, AgentDoor } from '../../../steps/shared/agent-start/agent-door';
import type { ChainRefusal } from '../../../steps/shared/agent-start/start-refused';
import type { RunGuards } from '../run-guards';
import type { HopRun } from './hop-run';
import type { StartGate } from '../../commands/start-gate';
import type { SubtaskPort } from '../../subtasks/port';

/** What the driver does with a refused start once the chain was asked. */
type Asked = { again: StepOptions } | { message: string };

/** What belongs to a hop: the gate's word before a step starts, the workspace check, and asking up the chain. */
export class HopGate {
  constructor(
    private readonly gate: StartGate,
    private readonly guards: RunGuards,
    private readonly runs: RunRepository,
    private readonly door: AgentDoor,
    private readonly subtasks?: SubtaskPort,
  ) {}

  /**
   * The gate's word before a step starts, on every hop: the start the hop goes on with, the options of a start that a
   * planner's answer made possible, or the message that ends the drive. A refused start asks the chain, and the run
   * left waiting for the person ends the drive.
   */
  async passGate(
    key: string,
    step: StepName,
    options: StepOptions,
    hop: HopRun,
  ): Promise<{ start: AdmittedStart } | { again: StepOptions } | { message: string }> {
    const admission = await this.gate.admit(key, step, options);
    if (admission.kind === 'blocked') return { message: admission.message };
    if (admission.kind === 'admitted') {
      const unfit = await this.guards.workspaceStop(key, step);
      return unfit ? { message: unfit } : { start: admission.start };
    }
    return this.askChain(key, admission, hop);
  }

  /** Asks the planners' chain the question of a refused start: it goes on from the answer, or ends with the line. */
  async askChain(key: string, refusal: ChainRefusal, hop: HopRun): Promise<Asked> {
    const run = await hop.row();
    let asked;
    try {
      asked = run ? await this.subtasks?.askUp(run, refusal.question, refusal.startLevel) : undefined;
    } catch (error) {
      // A model host that does not answer is no reply: the run waits for the host with its next try, and the resume
      // asks the chain again.
      if (!isHostOutage(error)) throw error;
      const waiting = await hop.fresh();
      if (waiting?.status === 'waiting') {
        await this.runs.release(waiting, {
          status: 'waiting',
          reason: {
            code: ERROR_CODES.HOST_UNAVAILABLE,
            message: error.message,
            retryAt: error.retryAt,
            refusedStart: true,
          },
          stepStartedAt: null,
        });
      }
      return { message: error.message };
    }
    return asked && asked.answer !== null
      ? { again: { auto: true, startBy: 'planner', level: asked.level } }
      : { message: refusal.message };
  }

  /** Called once the step is open: records how the visit was started, then wakes the parent as the first hop asked. */
  opening(key: string, step: StepName, start: AdmittedStart, options: StepOptions): () => Promise<void> {
    return async () => {
      await this.door.noteStep(key, step, start, options);
      await options.opened?.();
    };
  }
}
