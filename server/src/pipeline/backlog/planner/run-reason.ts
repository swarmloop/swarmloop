import { Injectable } from '@nestjs/common';
import { resultLine } from '../../../contract/event-text';
import { REASON } from '../../../contract/run-state';
import { blockedOnPerson } from '../../../contract/waits';
import type { RunEntity } from '../../../history/entities';
import { storedState } from '../../../history/run-state';
import { StepEventLog } from '../../../history/step-event.log';

/** Why a failed run or a run that waits for a person stands still, in the words the planner reads. */
@Injectable()
export class RunReasons {
  constructor(private readonly events: StepEventLog) {}

  /**
   * A run that waits for a person gives its stored code and message. A failed run gives its step and its error: the
   * stored code and message, or else the last line of the result its current step ended with, as the run page reads it.
   * Null for any other run, or a run that gives no reason.
   */
  async of(run: RunEntity): Promise<string | null> {
    const { state, reason } = storedState(run);
    if (blockedOnPerson(state, reason) && reason) return `${reason.code}: ${reason.message}`;
    if (state !== 'failed') return null;
    if (reason && reason.code !== REASON.blocked) return `${run.currentStep} step: ${reason.code}: ${reason.message}`;
    const end = await this.events.lastEnd(run.id, run.currentStep);
    const line = end ? resultLine(end.summary) : '';
    return line ? `${run.currentStep} step: ${line}` : null;
  }
}
