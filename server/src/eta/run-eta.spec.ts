import { HELD_BY_PLANNER, TAKES_LONGER, WAITS_FOR_YOU } from '../contract/views/eta';
import { at, emptyTable, liveRun, MIN, NOW } from './eta.spec-helpers';
import type { EtaTable } from './eta.types';
import { leftAfter, recheckAt, runEta } from './run-eta';
import { STEPS } from '../contract/steps/steps';
import { SEED_RUN_MS, seedFor } from './seed';

const tableOf = (implement: number[]): EtaTable => ({
  ...emptyTable(),
  plain: { steps: { implement }, visits: {}, whole: null },
});
const table = () => tableOf([30 * MIN]);

describe('leftAfter', () => {
  it('takes the median of what the longer samples still needed', () => {
    expect(leftAfter([10 * MIN, 20 * MIN, 40 * MIN, 90 * MIN], 15 * MIN)).toBe(25 * MIN);
  });

  it('gives null when no sample is longer than the time spent', () => {
    expect(leftAfter([10 * MIN, 20 * MIN], 20 * MIN)).toBeNull();
    expect(leftAfter([], 0)).toBeNull();
  });
});

describe('runEta', () => {
  it('gives the median of the samples to a run that has just entered the step', () => {
    const run = liveRun({ stepEnteredAt: NOW });
    expect(runEta(run, tableOf([10 * MIN, 30 * MIN, 50 * MIN]), NOW)).toEqual({ leftMs: 30 * MIN, doneAt: at(30) });
  });

  it('subtracts the time spent since the first entry into the step', () => {
    const eta = runEta(liveRun({ stepEnteredAt: at(-10), stepStartedAt: at(-1) }), table(), NOW);
    expect(eta).toEqual({ leftMs: 20 * MIN, doneAt: at(20) });
  });

  it('counts only the samples longer than the time spent', () => {
    const samples = [10 * MIN, 20 * MIN, 40 * MIN, 90 * MIN];
    const eta = runEta(liveRun({ stepEnteredAt: at(-15) }), tableOf(samples), NOW);
    expect(eta?.leftMs).toBe(25 * MIN);
  });

  it('says it takes longer than usual once the run has passed every sample, with no minimum time', () => {
    expect(runEta(liveRun({ stepEnteredAt: at(-30) }), table(), NOW)).toEqual(TAKES_LONGER);
    expect(runEta(liveRun({ stepEnteredAt: at(-90) }), table(), NOW)).toEqual(TAKES_LONGER);
  });

  it('leaves waits out of the time spent', () => {
    const waits = [{ from: at(-8), to: null }];
    expect(runEta(liveRun({ stepEnteredAt: at(-10), waits }), table(), NOW)?.leftMs).toBe(28 * MIN);
  });

  it('gives none to a run that waits for a person', () => {
    const run = liveRun({ state: 'waiting', reason: { code: 'NEEDS_ANSWERS', message: 'x' } });
    expect(runEta(run, table(), NOW)).toEqual(WAITS_FOR_YOU);
    expect(runEta(liveRun({ state: 'stopped' }), table(), NOW)).toEqual(WAITS_FOR_YOU);
  });

  it('gives none to a failed run or a wait its planner holds, which reads as held', () => {
    const held = { code: 'GIT_RULES', message: 'x' };
    expect(runEta(liveRun({ state: 'failed', reason: { code: 'STEP_FAILED', message: 'x' } }), table(), NOW)).toEqual(
      HELD_BY_PLANNER,
    );
    expect(runEta(liveRun({ state: 'waiting', reason: held }), table(), NOW)).toEqual(HELD_BY_PLANNER);
  });

  it('adds the time to the next try of a limit wait', () => {
    const limit = { runtime: 'agent', resumesAt: at(15) };
    const run = liveRun({ state: 'waiting', reason: { code: 'RUNTIME_LIMIT', message: 'x', limit } });
    expect(runEta(run, table(), NOW)?.leftMs).toBe(45 * MIN);
  });

  it('gives a finite estimate from the seed with no history, and says it takes longer after the seed', () => {
    const eta = runEta(liveRun({ stepEnteredAt: NOW }), emptyTable(), NOW);
    expect(eta?.leftMs).toBe(seedFor('implement'));
    expect(runEta(liveRun({ currentStep: 'unknown-step' }), emptyTable(), NOW)?.leftMs).toBe(SEED_RUN_MS);
    expect(runEta(liveRun({ stepEnteredAt: at(-seedFor('implement') / MIN) }), emptyTable(), NOW)).toEqual(
      TAKES_LONGER,
    );
  });

  it('gives none to an ended run', () => {
    expect(runEta(liveRun({ state: 'done' }), table(), NOW)).toBeUndefined();
  });

  describe('of an open relaunch', () => {
    const visits = { checks: 6 * MIN, commit: 1 * MIN, pipeline: 12 * MIN };
    const known = { ...emptyTable(), plain: { steps: { checks: [70 * MIN] }, visits, whole: null } };
    const run = liveRun({
      currentStep: 'checks',
      stepStartedAt: at(-2),
      stepEnteredAt: at(-50),
      relaunch: ['checks', 'commit', 'pipeline'],
    });

    it('sums the visit of each step it still runs, less what the current one has used', () => {
      expect(runEta(run, known, NOW)?.leftMs).toBe(17 * MIN);
      expect(runEta({ ...run, relaunch: undefined }, known, NOW)?.leftMs).toBe(20 * MIN);
    });

    it('takes a share of the seed for a step that has no visits yet', () => {
      const eta = runEta(liveRun({ currentStep: 'checks', relaunch: ['checks', 'pipeline'] }), emptyTable(), NOW);
      expect(eta?.leftMs).toBe((2 * SEED_RUN_MS) / STEPS.length);
    });

    it('says it takes longer than usual when its time is used up', () => {
      expect(runEta({ ...run, stepStartedAt: at(-19) }, known, NOW)).toEqual(TAKES_LONGER);
    });
  });
});

describe('recheckAt', () => {
  const samples = [10 * MIN, 20 * MIN, 40 * MIN];

  it('names the moment the time in the step passes the next longer sample', () => {
    expect(recheckAt(liveRun({ stepEnteredAt: at(-12) }), tableOf(samples), NOW)).toBe(at(8));
    expect(recheckAt(liveRun({ stepEnteredAt: NOW }), tableOf(samples), NOW)).toBe(at(10));
  });

  it('names nothing once the run is past the longest sample', () => {
    expect(recheckAt(liveRun({ stepEnteredAt: at(-40) }), tableOf(samples), NOW)).toBeNull();
  });

  it('counts the waits out of the time spent', () => {
    const waits = [{ from: at(-8), to: at(-4) }];
    expect(recheckAt(liveRun({ stepEnteredAt: at(-12), waits }), tableOf(samples), NOW)).toBe(at(2));
  });

  it('names nothing for a run in a person or a timed wait', () => {
    const person = liveRun({ state: 'waiting', reason: { code: 'NEEDS_ANSWERS', message: 'x' }, stepEnteredAt: NOW });
    const limit = { runtime: 'agent', resumesAt: at(15) };
    const timed = liveRun({
      state: 'waiting',
      reason: { code: 'RUNTIME_LIMIT', message: 'x', limit },
      stepEnteredAt: NOW,
    });
    expect(recheckAt(person, tableOf(samples), NOW)).toBeNull();
    expect(recheckAt(timed, tableOf(samples), NOW)).toBeNull();
  });

  it('names the moment the time of an open relaunch is used up', () => {
    const known = { ...emptyTable(), plain: { steps: {}, visits: { checks: 6 * MIN, commit: 1 * MIN }, whole: null } };
    const run = liveRun({ currentStep: 'checks', stepStartedAt: at(-2), relaunch: ['checks', 'commit'] });
    expect(recheckAt(run, known, NOW)).toBe(at(5));
  });
});
