import type { OpenedStep } from '../../step-run';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import { writeRunState } from '../../../history/run-state';
import type { RunEntity } from '../../../history/entities';
import { retrying } from './review-input';

const opened = (previousStatus: string): OpenedStep =>
  ({ run: { id: 1 }, prior: null, previousStep: 'code-review', previousStatus }) as unknown as OpenedStep;

describe('retrying a code review', () => {
  it.each(['failed', 'running', 'stopped'])(
    'keeps the answers of the reviewers after a run stored %s',
    async (status) => {
      await expect(retrying({} as VisitRepository, opened(status))).resolves.toBe(true);
    },
  );

  it('keeps the answers of the reviewers after a run that waited on a person', async () => {
    const prior = {} as RunEntity;
    writeRunState(prior, { status: 'waiting', reason: { code: 'LOOP_LIMIT', message: 'm' } });
    const held = { ...opened('waiting'), prior } as unknown as OpenedStep;
    await expect(retrying({} as VisitRepository, held)).resolves.toBe(true);
  });

  it('starts a fresh round after a done run', async () => {
    await expect(retrying({} as VisitRepository, opened('done'))).resolves.toBe(false);
  });
});
