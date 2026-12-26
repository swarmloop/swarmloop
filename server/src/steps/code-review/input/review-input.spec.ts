import type { OpenedStep } from '../../step-run';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import { writeRunState } from '../../../history/run-state';
import type { RunEntity, StepStatEntity } from '../../../history/entities';
import { HeldInputs } from '../../contract/input-reader';
import { foreignReviewOf, interruptedAttempt, retrying, storedCheckout } from './review-input';

const opened = (previousStatus: string, stats: Partial<StepStatEntity>[] = []): OpenedStep =>
  ({ run: { id: 1 }, prior: null, previousStep: 'code-review', previousStatus, stats }) as unknown as OpenedStep;

describe('retrying a code review', () => {
  it.each(['failed', 'running', 'stopped'])('keeps the answers of the reviewers after a run stored %s', (status) => {
    expect(retrying(opened(status))).toBe(true);
  });

  it('keeps the answers of the reviewers after a run that waited on a person', () => {
    const prior = {} as RunEntity;
    writeRunState(prior, { status: 'waiting', reason: { code: 'LOOP_LIMIT', message: 'm' } });
    const held = { ...opened('waiting'), prior } as unknown as OpenedStep;
    expect(retrying(held)).toBe(true);
  });

  it('starts a fresh round after a done run', () => {
    expect(retrying(opened('done'))).toBe(false);
  });

  it('retries after a failed code-review visit of its held stats, and not after a done one', () => {
    const failed = [
      { step: 'code-review', status: 'done' },
      { step: 'code-review', status: 'failed' },
    ];
    expect(retrying(opened('waiting', failed))).toBe(true);
    expect(retrying(opened('waiting', [...failed, { step: 'code-review', status: 'done' }]))).toBe(false);
  });

  it('retries after a code-review visit that a planned restart cut and stored interrupted', () => {
    const cut = [{ step: 'code-review', status: 'interrupted', killReason: 'process died' }];
    expect(retrying(opened('waiting', cut))).toBe(true);
    expect(retrying(opened('waiting', [{ step: 'code-review', status: 'interrupted', killReason: null }]))).toBe(false);
  });
});

describe('the interrupted code review attempt', () => {
  it('is the attempt of the latest code-review visit held, and none without one', () => {
    const stats = [
      { step: 'code-review', attemptId: 'first' },
      { step: 'code-review', attemptId: 'second' },
      { step: 'merge-request', attemptId: 'other' },
    ];
    expect(interruptedAttempt(opened('failed', stats))).toBe('second');
    expect(interruptedAttempt(opened('failed'))).toBeNull();
  });
});

describe('the start of a review from what was held', () => {
  const held = (run: Partial<RunEntity> | null, bodies: Record<string, string> = {}) =>
    new HeldInputs(run as RunEntity | null, new Map(Object.entries(bodies)));

  it('takes a stored checkout for a run with a target path and no implementation', () => {
    expect(storedCheckout(held({ targetPath: '/checkout' }))).toBe(true);
    expect(storedCheckout(held({ targetPath: '/checkout' }, { implementation: '' }))).toBe(false);
    expect(storedCheckout(held({ targetPath: null }))).toBe(false);
    expect(storedCheckout(held(null))).toBe(false);
  });

  it('takes a review for a run whose flow has no implementation phase as foreign', async () => {
    const flows = (phases: string[]) => ({ activePhases: async () => phases }) as unknown as FlowRepository;
    expect(await foreignReviewOf(flows(['code-review']), held({ id: 1 }))).toBe(true);
    expect(await foreignReviewOf(flows(['implementation']), held({ id: 1 }))).toBe(false);
    expect(await foreignReviewOf(flows(['code-review']), held(null))).toBe(false);
  });
});
