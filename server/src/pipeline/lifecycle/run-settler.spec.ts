import 'reflect-metadata';
import type { RunEntity } from '../../history/entities';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { RunSettler } from './run-settler';

const JOURNAL = JSON.stringify({ repo: { checkpoint: 'applying', generation: 1, path: '/none', fingerprint: 'x' } });

/** A settler over an unfinished journal; `pending` are the types of the commands the run has still to run. */
function settlerWith(pending: string[]) {
  const rebased: string[] = [];
  const nothing = null as never;
  const settler = new RunSettler(
    { release: async (run: RunEntity) => run, findRun: async () => null } as never,
    { latestBody: async () => JOURNAL } as never,
    nothing,
    nothing,
    nothing,
    nothing,
    nothing,
    nothing,
    { rebase: async (key: string) => void rebased.push(key) } as never,
    { ensure: async () => undefined } as never,
    nothing,
    nothing,
    nothing,
    { pending: async () => pending.map((type) => ({ type })) } as never,
  );
  return { settler, rebased };
}

const run = { id: 1, key: 'proj-1', status: 'running', generation: 1 } as RunEntity;

describe('RunSettler.settleRebase', () => {
  it('leaves a run with a rebase command still to run to that command, and rebases nothing itself', async () => {
    const { settler, rebased } = settlerWith(['rebase']);

    expect(await settler.settleRebase(run)).toBe(false);
    expect(rebased).toEqual([]);
  });

  it('settles the journal itself when the only pending command is not a rebase', async () => {
    const { settler } = settlerWith(['resume']);

    expect(await settler.settleRebase(run)).toBe(true);
  });
});

describe('RunSettler.settleAttempt with a stored result', () => {
  it('ends the running container of an attempt whose agent stored a final result, then settles it as interrupted', async () => {
    const nothing = null as never;
    const order: string[] = [];
    const attemptRunning = jest.fn(async () => {
      order.push('probe');
      return true;
    });
    const killAttempt = jest.fn(async () => {
      order.push('kill');
      return true;
    });
    const finalize = jest.fn(async () => void order.push('finalize'));
    const hasResult = jest.fn().mockResolvedValue(true);
    const settler = new RunSettler(
      nothing,
      nothing,
      { finalize } as never,
      { attemptRunning, killAttempt } as never,
      new AppConfig(testEnv()),
      { iso: () => '2026-01-01T00:00:00.000Z', now: () => 0 },
      { hasResult, lastOfAttempt: async () => ({ kind: 'attempt.finished' }) } as never,
      nothing,
      nothing,
      nothing,
      { closeOpen: async () => undefined } as never,
      { closeLeftOpen: async () => undefined } as never,
      { read: async () => ({ tokensIn: 7, tokensOut: 3, usd: 0.5, callIds: [11] }) } as never,
      nothing,
    );
    const attempt = {
      id: 5,
      key: 'K-1',
      currentStep: 'implement',
      activeAttempt: 'a1',
      status: 'running',
      spentUsd: 1,
    } as RunEntity;
    const decision = { relaunch: false as const, cause: null };
    expect(await settler.settleAttempt(attempt, async () => decision)).toEqual(decision);
    expect(hasResult).toHaveBeenCalledWith(5, 'implement', 'a1');
    expect(killAttempt).toHaveBeenCalledWith('a1');
    expect(order).toEqual(['probe', 'kill', 'finalize']);
    expect(finalize).toHaveBeenCalledWith(
      'a1',
      attempt,
      expect.objectContaining({ status: 'failed', killReason: 'process died', tokensIn: 7, usd: 0.5, callIds: [11] }),
      undefined,
    );
    // The settler no longer copies the spend onto the run: the call rows keep it (kept figures).
    expect(attempt.spentUsd).toBe(1);
  });
});
