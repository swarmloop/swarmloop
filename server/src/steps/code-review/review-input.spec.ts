import type { OpenedStep } from '../step-run';
import type { VisitRepository } from '../../history/visit.repository';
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

  it('starts a fresh round after a done run', async () => {
    await expect(retrying({} as VisitRepository, opened('done'))).resolves.toBe(false);
  });
});
