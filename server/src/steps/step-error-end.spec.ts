import { REASON, STOP_NOTE } from '../contract/states/run-state';
import { FakeClock } from '../core/fake-clock.spec-helpers';
import { ChecksStopped } from '../environment/checks/check-pool';
import { EnvironmentDoesNotBuild } from '../environment/project/preparation';
import { ContainerDropped } from '../sandbox/containers/container-gate';
import { stoppedWords } from '../contract/states/state-words';
import { StepStopped } from '../agent/run/step-stopped';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { GitAuthorRefused, NoReplyAddressUnread, SwarmloopError } from '../core/errors/swarmloop-error';
import { RendererUnavailable } from '../sandbox/render/renderer-unavailable';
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

describe('an environment that does not build', () => {
  it('ends the step waiting on main, with the words naming the repository and the file', () => {
    const end = errorEnd(new EnvironmentDoesNotBuild('shop', '.swarmloop/Dockerfile'), '10:00', new FakeClock(), {
      RECONCILE_MS: 1000,
    });
    expect(end).toEqual({
      outcome: 'waiting',
      exitCode: 0,
      line: '10:00 waits for the environment of shop to build: .swarmloop/Dockerfile does not build on its base',
      code: REASON.waitsForMain,
    });
  });
});

describe('a container outage', () => {
  const env = { RECONCILE_MS: 1000 };

  it('keeps the words of a renderer that did not answer, with the next try', () => {
    const end = errorEnd(new RendererUnavailable('connection refused'), '10:00', new FakeClock(), env);
    expect(end).toMatchObject({ outcome: 'waiting', code: ERROR_CODES.DOCKER_UNAVAILABLE });
    expect(end?.line).toBe(`10:00 the renderer did not answer: connection refused; next try at ${end?.retryAt}`);
  });

  it('says that docker did not answer for any other docker outage', () => {
    const error = new SwarmloopError('docker is not running', { code: ERROR_CODES.DOCKER_UNAVAILABLE });
    const end = errorEnd(error, '10:00', new FakeClock(), env);
    expect(end?.line).toBe(`10:00 docker did not answer; next try at ${end?.retryAt}`);
  });
});

describe('a push refused for its author address', () => {
  it('ends waiting on GIT_RULES with the commit, the address and what to do', () => {
    const error = new GitAuthorRefused(
      'push declined due to email privacy restrictions',
      'shop',
      'abc123',
      'dev@example.com',
    );
    const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    expect(end).toMatchObject({ outcome: 'waiting', exitCode: 1, code: ERROR_CODES.GIT_RULES });
    expect(end?.line).toContain('abc123');
    expect(end?.line).toContain('dev@example.com');
    expect(end?.line).toContain(error.hint);
    expect(end?.line).not.toContain('put the rule into .swarmloop.json');
  });
});

describe('a starter with no no-reply address', () => {
  it('ends waiting on GIT_RULES with the person, the host and what to do', () => {
    const error = new NoReplyAddressUnread('ann', 'GitLab');
    const end = errorEnd(error, '10:00', new FakeClock(), { RECONCILE_MS: 1000 });
    expect(end).toMatchObject({ outcome: 'waiting', exitCode: 1, code: ERROR_CODES.GIT_RULES });
    expect(end?.line).toContain('ann');
    expect(end?.line).toContain('GitLab');
    expect(end?.line).toContain('no-reply address');
    expect(end?.line).toContain(error.hint);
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
