import { REASON, STOP_NOTE } from '../contract/states/run-state';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { ChecksStopped } from '../environment/checks/check-pool';
import { ContainerDropped } from '../sandbox/containers/container-gate';
import { stoppedWords } from '../contract/states/state-words';
import { StepStopped } from '../agent/run/step-stopped';
import { errorEnd, stoppedEndReason } from './step-error-end';

describe('errorEnd', () => {
  it('ends a step stopped with the stop note when a Stop took its check commands out of the line', () => {
    const end = errorEnd(new ChecksStopped(), '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    expect(end).toEqual({ outcome: 'stopped', exitCode: 1, line: `10:00 ${STOP_NOTE}`, code: REASON.stopped });
  });

  it('ends a step stopped with the stop note when a Stop took its container out of the pause wait', () => {
    const end = errorEnd(new ContainerDropped(), '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    expect(end).toEqual({ outcome: 'stopped', exitCode: 1, line: `10:00 ${STOP_NOTE}`, code: REASON.stopped });
  });
});

describe('stoppedEndReason', () => {
  const clock = new FakeClock();
  const stopByL = { code: REASON.stopped, message: stoppedWords('L'), by: 'L' };

  it.each([
    ['StepStopped', new StepStopped()],
    ['ChecksStopped', new ChecksStopped()],
    ['ContainerDropped', new ContainerDropped()],
  ])('keeps who stopped the run when %s ends the step late', (_name, error) => {
    const end = errorEnd(error, '10:00', clock, { RECONCILE_MS: 1000 });
    expect(end?.outcome).toBe('stopped');
    expect(stoppedEndReason({ ...stopByL, message: 'old' }, end?.line ?? '')).toEqual(stopByL);
  });

  it('says what the step saw when no Stop stored its reason', () => {
    expect(stoppedEndReason(null, STOP_NOTE)).toEqual({ code: REASON.stopped, message: STOP_NOTE });
  });
});
