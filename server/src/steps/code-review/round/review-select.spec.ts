import type { DocumentRepository } from '../../../history/documents/document.repository';
import { resultAnswer } from '../../../testing/result-answer';
import { selectReviewers } from './review-select';

const REVIEW = { decision: 'ok', review: 'Checked the diff.', summary: ['checked'] };
const CHECKED = { quality: 'checked', security: 'checked', architecture: 'checked' };

/** The code reviewer's interrupted attempt answers with `sections`; the other reviewers said nothing. */
function recover(sections: Record<string, string>) {
  const said = [resultAnswer('Done.', { ...REVIEW, sections })];
  const events = {
    agentText: async (_run: number, step: string) => (step === 'code-review-code' ? said : []),
  };
  const documents = { latestBody: async () => null } as unknown as DocumentRepository;
  return selectReviewers(documents, events, {
    key: 'PROJ-95',
    runId: 95,
    fresh: false,
    retry: true,
    attemptId: 'aaa',
    counts: async () => false,
  });
}

describe('selectReviewers recovers an interrupted attempt', () => {
  it('does not take an ok review that holds a finding, so the reviewer runs again', async () => {
    const round = await recover({ ...CHECKED, architecture: 'The parser repeats the split of parse.ts.' });
    expect(round.kept.some((opinion) => opinion.kind === 'review_code')).toBe(false);
    expect(round.pending.map((reviewer) => reviewer.name)).toContain('code');
  });

  it('takes an ok review whose sections are all checked', async () => {
    const round = await recover(CHECKED);
    expect(round.kept.find((opinion) => opinion.kind === 'review_code')?.decision).toBe('ok');
    expect(round.pending.map((reviewer) => reviewer.name)).not.toContain('code');
  });
});
