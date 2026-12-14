import { FakeClock } from '../core/fake-clock.spec-helpers';
import { BacklogPassHealth } from '../pipeline/backlog/scheduling/pass-health';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { ReadinessBacklogPass } from './backlog-pass';

describe('ReadinessBacklogPass', () => {
  function build() {
    const clock = new FakeClock();
    const health = new BacklogPassHealth(clock);
    return { clock, health, item: new ReadinessBacklogPass(health) };
  }

  it('is ok without a failure', () => {
    expect(build().item.outcome()).toMatchObject({ status: 'ok', line: 'The backlog pass works', short: 'works' });
  });

  it('warns, never fails, with since, the first line and the id', () => {
    const { clock, health, item } = build();
    health.failed(new Error('record.proof.join is not a function\n    at x'));
    const id = health.current()?.errorId;
    const outcome = item.outcome();
    expect(outcome.status).toBe('warn');
    expect(outcome.line).toBe(
      `The backlog pass fails since ${clock.iso()}: record.proof.join is not a function (${id})`,
    );
    expect(outcome.short).toBe('pass fails');
    expect(outcome.action).toContain('error id');
  });

  it('shows the message of an error that has no prefix', () => {
    const { health, item } = build();
    health.failed(new SwarmloopError('database is locked'));
    const id = health.current()?.errorId;
    expect(item.outcome().line).toContain(`database is locked (${id})`);
    expect(item.outcome().line).not.toContain('failed');
  });

  it('is ok again after a pass that works', () => {
    const { health, item } = build();
    health.failed(new Error('x'));
    health.succeeded();
    expect(item.outcome().status).toBe('ok');
  });
});
