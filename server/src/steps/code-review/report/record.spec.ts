import type { ReviewReportResult } from '../../../agent-result/definitions/review-report';
import { opinionOf, renderReview, reportDocuments, reviewDocuments, ruledOutOpinion, summaryNote } from './record';
import { RETIRED_REVIEWERS } from '../../../contract/steps/steps';
import { storedReview } from '../../../agent-result/stored-review';

const RETURN = {
  decision: 'return' as const,
  review: 'summary:\n- The parser drops an empty segment',
  summary: ['The parser drops an empty segment'],
};

describe('review documents', () => {
  it.each(['requirements', ...RETIRED_REVIEWERS])(
    'round-trips an old %s review containing a met line through its result codec',
    (name) => {
      const entry = 'met: the parser keeps the segment (src/parser.ts)';
      const kind = `review_${name}`;
      const legacy = storedReview(name, [{ kind, body: `summary:\n- ${entry}\n\ndecision: ok\n` }]);
      if (!legacy) {
        throw new Error('the legacy review is missing');
      }
      const restored = storedReview(name, reviewDocuments(opinionOf(kind, legacy)));
      expect(restored).toEqual({ ...legacy, notes: [] });
      expect(restored?.summary).toEqual([entry]);
      expect(restored?.met).toEqual(name === 'requirements' ? ['src/parser.ts'] : undefined);
    },
  );

  it('renders the review followed by the decision line', () => {
    expect(renderReview(RETURN)).toBe('summary:\n- The parser drops an empty segment\ndecision: return\n');
  });

  it('writes one line for each section that found something, and none for a section that is checked', () => {
    const sections = { quality: 'checked', security: 'The query is built from the request.' };
    expect(renderReview({ ...RETURN, sections })).toBe(
      'summary:\n- The parser drops an empty segment\nsecurity: The query is built from the request.\ndecision: return\n',
    );
    expect(renderReview({ ...RETURN, sections: { quality: 'checked', security: 'checked' } })).toBe(
      renderReview(RETURN),
    );
  });

  it('renders a ruled-out result with its findings, and stores it with decision ok', () => {
    const sections = { quality: 'checked', security: 'The query is built from the request.' };
    const ruled = ruledOutOpinion('review_code', { ...RETURN, sections }, 'It is fine.');
    expect(ruled.body).toBe(
      'summary:\n- The parser drops an empty segment\nsecurity: The query is built from the request.\n' +
        'decision: ok\nreason: The planner ruled the finding out: It is fine.\n',
    );
    expect(storedReview('code', reviewDocuments(ruled))).toMatchObject({ decision: 'ok', sections });
  });

  it('writes one line for each requirement mark in id order before the decision line', () => {
    const requirements = [
      { id: 'R10', status: 'met' as const, note: 'in a.ts' },
      { id: 'R2', status: 'missing' as const, note: 'no case' },
    ];
    expect(renderReview({ ...RETURN, requirements })).toBe(
      'summary:\n- The parser drops an empty segment\nR2 missing: no case\nR10 met: in a.ts\ndecision: return\n',
    );
  });

  it('keeps the marks through the stored result', () => {
    const requirements = [{ id: 'R1', status: 'partial' as const, note: 'half' }];
    const documents = reviewDocuments(opinionOf('review_requirements', { ...RETURN, requirements }));
    expect(storedReview('requirements', documents)?.requirements).toEqual(requirements);
  });

  it('stores the rendered review next to the result it was rendered from', () => {
    const documents = reviewDocuments(opinionOf('review_code', RETURN));
    expect(documents.map((document) => document.kind)).toEqual(['review_code', 'review_code_result']);
    expect(documents[0].body).toBe('summary:\n- The parser drops an empty segment\ndecision: return\n');
    expect(JSON.parse(documents[1].body)).toEqual(RETURN);
  });

  it('renders the reviewer reason after the decision line, and nothing without one', () => {
    const answered = renderReview({ ...RETURN, decision: 'ok', reason: 'The answer holds.' });
    expect(answered).toBe('summary:\n- The parser drops an empty segment\ndecision: ok\nreason: The answer holds.\n');
    expect(renderReview(RETURN)).toBe('summary:\n- The parser drops an empty segment\ndecision: return\n');
  });

  it('gives the handoff the summary list, or the decision when there is none', () => {
    expect(summaryNote(RETURN)).toBe('- The parser drops an empty segment\n');
    expect(summaryNote({ ...RETURN, summary: [] })).toBe('- return\n');
  });
});

describe('report documents', () => {
  it('stores the report text it is given and the parts it was rendered from', () => {
    const parts: ReviewReportResult = {
      line: 'Parser fixed.',
      done: ['one thing'],
      worthALook: [],
      notes: { requirements: 'a', code: 'b', behavior: 'c' },
      risk: 'low',
      riskReason: 'small',
    };
    const documents = reportDocuments('the report\n', parts);
    expect(documents.map((document) => document.kind)).toEqual(['review_report', 'review_report_result']);
    expect(documents[0].body).toBe('the report\n');
    expect(JSON.parse(documents[1].body)).toEqual(parts);
  });
});
