import { FakeClock } from '../../../core/fake-clock.spec-helpers';
import { BacklogPassHealth } from './pass-health';

describe('BacklogPassHealth', () => {
  it('has no failure at the start', () => {
    expect(new BacklogPassHealth(new FakeClock()).current()).toBeNull();
  });

  it('keeps the message, the id and the time of a failure', () => {
    const clock = new FakeClock();
    const health = new BacklogPassHealth(clock);
    health.failed(new Error('record.proof.join is not a function\n    at x'));
    const failure = health.current();
    expect(failure?.since).toBe(clock.iso());
    expect(failure?.errorId).toMatch(/^E-[0-9a-z]{8}$/);
    expect(failure?.message).toBe(`backlog pass failed: record.proof.join is not a function (${failure?.errorId})`);
  });

  it('keeps the first since while failures go on, with the newest id and message', () => {
    const clock = new FakeClock();
    const health = new BacklogPassHealth(clock);
    health.failed(new Error('one'));
    const first = health.current();
    clock.advance(60_000);
    health.failed(new Error('two'));
    const second = health.current();
    expect(second?.since).toBe(first?.since);
    expect(second?.errorId).not.toBe(first?.errorId);
    expect(second?.message).toContain('two');
  });

  it('clears on a pass that works, and a later failure has a new since', () => {
    const clock = new FakeClock();
    const health = new BacklogPassHealth(clock);
    health.failed(new Error('one'));
    health.succeeded();
    expect(health.current()).toBeNull();
    clock.advance(60_000);
    health.failed(new Error('two'));
    expect(health.current()?.since).toBe(clock.iso());
  });
});
