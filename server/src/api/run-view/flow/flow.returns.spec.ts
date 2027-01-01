import type { RunEntity, StepStatEntity } from '../../../history/entities';
import type { LoopEventEntity } from '../../../history/entities';
import type { CheckCommandView } from '../../../contract/api';
import { SERVICES_STOPPED_WORDS } from '../../../contract/reasons/services-stopped';
import { REBASE_COUNTER } from '../../../history/visits/loop-detail';
import { returns } from './flow';
import { stepStatus } from '../status';
import type { RunRow } from '../../../history/runs/reads/listed-runs';

describe('return lines', () => {
  it('lists returns from checks, code-review and pipeline in board order', () => {
    const run = { attemptsReview: 1, attemptsPipeline: 2, attemptsChecks: 3 } as RunEntity;
    expect(returns(run).map((edge) => edge.from)).toEqual(['checks', 'code-review', 'pipeline']);
  });
});

describe('return reasons', () => {
  const loops = [
    { counter: 'checks', reason: 'required checks failed', detail: '{"commands":["lint"]}' },
    { counter: 'pipeline', reason: 'old\nline', detail: null },
    { counter: 'pipeline', reason: 'job test failed\nmore', detail: null },
  ] as LoopEventEntity[];

  it('names the failed command for checks and the first line of the latest reason otherwise', () => {
    const run = { attemptsPipeline: 2, attemptsChecks: 1 } as RunEntity;
    expect(returns(run, loops).map((edge) => edge.why)).toEqual(['lint', 'job test failed']);
  });

  it('names the services as the reason when they stopped every command of a checks return', () => {
    const stopped = [
      { counter: 'checks', reason: 'required checks failed', detail: '{"commands":[],"services":true}' },
    ] as LoopEventEntity[];
    const run = { attemptsChecks: 1 } as RunEntity;
    expect(returns(run, stopped)[0]?.why).toBe(SERVICES_STOPPED_WORDS);
  });

  it('gives no reason without loop events', () => {
    const run = { attemptsChecks: 1 } as RunEntity;
    expect(returns(run)[0]).not.toHaveProperty('why');
  });
});

describe('return words', () => {
  const at = '2026-11-25T10:00:00.000Z';
  const loops = [
    {
      counter: 'review',
      reason: 'review_requirements,review_quality',
      detail: null,
      createdAt: '2026-11-25T09:00:00.000Z',
    },
    { counter: 'review', reason: 'review_requirements,review_quality,review_regressions', detail: null, createdAt: at },
    {
      counter: 'checks',
      reason: 'required checks failed',
      detail: '{"commands":["npm test --prefix dashboard"]}',
      createdAt: at,
    },
  ] as LoopEventEntity[];
  const rows = [{ command: 'npm test --prefix dashboard', name: 'dashboard tests' }] as CheckCommandView[];
  const run = { attemptsReview: 2, attemptsChecks: 1 } as RunEntity;

  it('says when and why each return happened in words, with its counts as they were', () => {
    expect(returns(run, loops, rows)).toMatchObject([
      { from: 'checks', count: 1, at, words: 'Checks sent it back: dashboard tests' },
      { from: 'code-review', count: 2, at, words: 'Code review sent it back: requirements, quality, regressions' },
    ]);
  });

  it('gives neither without a loop event', () => {
    expect(returns(run)[0]).not.toHaveProperty('words');
    expect(returns(run)[0]).not.toHaveProperty('at');
  });
});

describe('automatic rebase lines', () => {
  const rebase = (detail: object | null, createdAt: string): LoopEventEntity =>
    ({
      counter: REBASE_COUNTER,
      reason: 'merge conflict: automatic rebase',
      detail: detail ? JSON.stringify(detail) : null,
      createdAt,
    }) as LoopEventEntity;

  it('shows an automatic rebase as its own line from the step it started at to the step the run went to, in words', () => {
    const loops = [
      rebase({ from: 'checks', to: 'implement' }, '2026-11-25T09:00:00.000Z'),
      rebase({ from: 'pipeline', to: 'checks' }, '2026-11-25T10:00:00.000Z'),
    ];

    const edges = returns({ attemptsPipeline: 2 } as RunEntity, loops);

    expect(edges.map((edge) => edge.counter)).toEqual(['rebase', 'rebase']);
    expect(edges).toMatchObject([
      {
        from: 'checks',
        to: 'implement',
        count: 1,
        at: '2026-11-25T09:00:00.000Z',
        words: 'The target branch moved and the run was rebased; the conflict went to implement',
      },
      {
        from: 'pipeline',
        to: 'checks',
        count: 1,
        at: '2026-11-25T10:00:00.000Z',
        words: 'The target branch moved and the run was rebased; it went on to checks',
      },
    ]);
  });

  it('counts only CI returns on the CI line, and the CI and rebase lines together count attemptsPipeline', () => {
    const loops = [
      { counter: 'pipeline', reason: 'job test failed', detail: null, createdAt: '2026-11-25T08:00:00.000Z' },
      rebase({ from: 'pipeline', to: 'implement' }, '2026-11-25T09:00:00.000Z'),
      rebase({ from: 'pipeline', to: 'implement' }, '2026-11-25T10:00:00.000Z'),
    ] as LoopEventEntity[];

    const edges = returns({ attemptsPipeline: 3 } as RunEntity, loops);

    expect(edges.map((edge) => [edge.counter, edge.count, edge.why])).toEqual([
      ['pipeline', 1, 'job test failed'],
      ['rebase', 2, 'merge conflict: automatic rebase'],
    ]);
    expect(edges.reduce((sum, edge) => sum + edge.count, 0)).toBe(3);
  });

  it('reads a rebase row with no detail as a rebase at the pipeline', () => {
    const edges = returns({ attemptsPipeline: 1 } as RunEntity, [rebase(null, '2026-11-25T09:00:00.000Z')]);

    expect(edges).toMatchObject([
      { counter: 'rebase', from: 'pipeline', to: 'pipeline', words: 'The target branch moved and the run was rebased' },
    ]);
  });
});

describe('status of a step whose visit waited or sent work back', () => {
  const run = { status: 'running', currentStep: 'implement', activeAttempt: null } as RunRow;
  const visit = (status: string) => ({ id: 1, step: 'checks', attempt: 1, status, killReason: null }) as StepStatEntity;

  it('reads a loop step as returned, whether its visit waited or sent work back', () => {
    expect(stepStatus('checks', run, visit('returned'))).toBe('returned');
    expect(stepStatus('checks', run, visit('waiting'))).toBe('returned');
  });
});
