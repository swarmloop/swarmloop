import { CODE_REVIEWERS } from '../../contract/steps/steps';
import { readResult } from '../read-result';
import { resultPrompt } from '../result-prompt';
import { block } from '../result.spec-helpers';
import {
  isChecked,
  reviewAnswerDefinition,
  reviewDefinition,
  reviewRecoveredDefinition,
  reviewStoredDefinition,
} from './review';
import { reviewReport } from './review-report';

const REVIEW = {
  decision: 'return',
  review: 'The parser drops a segment.\n- a: b',
  summary: ['the parser drops a segment'],
};
const SECTIONS = {
  code: { quality: 'checked', security: 'checked', architecture: 'checked' },
  behavior: { regressions: 'checked', performance: 'checked' },
};
const reviewOf = (name: string) => ({ ...REVIEW, ...(name in SECTIONS ? { sections: SECTIONS[name as 'code'] } : {}) });
const REPORT = {
  line: 'The parser keeps an empty segment.',
  done: ['Parser fixed.'],
  worthALook: [{ place: 'parser.ts', reason: 'the split rule changed' }],
  notes: Object.fromEntries(CODE_REVIEWERS.map((name) => [name, 'All ok.'])),
  risk: 'low',
  riskReason: 'a small change',
};

describe('review result', () => {
  it.each(CODE_REVIEWERS)('defines review_%s with its own kind', (name) => {
    expect(reviewDefinition(name).name).toBe(`review_${name}`);
    expect(reviewDefinition(name).kind).toBe(`review_${name}_result`);
  });

  it('reads a valid block', () => {
    expect(readResult(reviewDefinition('quality'), block(REVIEW))).toEqual({ ok: true, value: REVIEW });
  });

  it.each(CODE_REVIEWERS)('lets review_%s ask one question, and refuses one that is not a text', (name) => {
    const asked = { ...reviewOf(name), question: 'Keep the cursor or the page number?' };
    expect(readResult(reviewDefinition(name), block(asked))).toEqual({ ok: true, value: asked });
    expect(readResult(reviewDefinition(name), block({ ...reviewOf(name), question: 3 })).ok).toBe(false);
    expect(resultPrompt(reviewDefinition(name))).toContain('- question (string, optional)');
  });

  it('gives the report definition no question', () => {
    expect(resultPrompt(reviewReport)).not.toContain('question');
  });

  it('asks for a reason only in the answer definition, under the same result name', () => {
    expect(reviewAnswerDefinition('quality').name).toBe(reviewDefinition('quality').name);
    expect(resultPrompt(reviewDefinition('quality'))).not.toContain('reason');
    expect(resultPrompt(reviewAnswerDefinition('quality'))).toContain('- reason (string, required)');
    const without = readResult(reviewAnswerDefinition('quality'), block(REVIEW));
    expect(without.ok === false && without.errors[0]).toContain('reason');
    expect(readResult(reviewAnswerDefinition('quality'), block({ ...REVIEW, reason: 'It holds.' })).ok).toBe(true);
    expect(readResult(reviewDefinition('quality'), block({ ...REVIEW, reason: 'It holds.' })).ok).toBe(false);
  });

  it('reads a requirements result with or without its marks', () => {
    const marks = [{ id: 'R1', status: 'partial', note: 'the empty case is missing' }];
    expect(readResult(reviewDefinition('requirements'), block(REVIEW)).ok).toBe(true);
    expect(readResult(reviewDefinition('requirements'), block({ ...REVIEW, requirements: marks })).ok).toBe(true);
    const requirements = { ...REVIEW, requirements: marks };
    expect(readResult(reviewDefinition('requirements'), block(requirements))).toEqual({
      ok: true,
      value: requirements,
    });
    const bad = readResult(
      reviewDefinition('requirements'),
      block({ ...REVIEW, requirements: [{ ...marks[0], status: 'half' }] }),
    );
    expect(bad.ok === false && bad.errors[0]).toContain('status');
  });

  it('asks the code and behavior reviewers for one entry per named section', () => {
    expect(readResult(reviewDefinition('code'), block(reviewOf('code')))).toMatchObject({ ok: true });
    expect(resultPrompt(reviewDefinition('code'))).toContain('- sections (object, required)');
    const withoutSecurity = readResult(
      reviewDefinition('code'),
      block({ ...REVIEW, sections: { quality: 'checked' } }),
    );
    expect(withoutSecurity.ok === false && withoutSecurity.errors[0]).toContain('sections.security');
    const withoutSections = readResult(reviewDefinition('behavior'), block(REVIEW));
    expect(withoutSections.ok === false && withoutSections.errors[0]).toContain('sections');
    const withoutPerformance = readResult(
      reviewDefinition('behavior'),
      block({ ...REVIEW, sections: { regressions: 'the caller breaks' } }),
    );
    expect(withoutPerformance.ok === false && withoutPerformance.errors[0]).toContain('sections.performance');
    expect(readResult(reviewDefinition('requirements'), block(REVIEW)).ok).toBe(true);
    const behavior = { ...REVIEW, sections: { regressions: 'checked', performance: 'checked' } };
    expect(readResult(reviewDefinition('behavior'), block(behavior)).ok).toBe(true);
  });

  it('asks the code reviewer for the architecture section, and reads a stored result that has none', () => {
    const value = { ...REVIEW, sections: { quality: 'checked', security: 'checked' } };
    const answer = readResult(reviewDefinition('code'), block(value));
    expect(answer.ok === false && answer.errors[0]).toContain('sections.architecture');
    expect(readResult(reviewStoredDefinition('code'), block(value)).ok).toBe(true);
  });

  it('refuses decision ok while a section holds a finding, and reads that stored result and the recovered one', () => {
    const value = {
      ...reviewOf('code'),
      decision: 'ok',
      sections: { ...SECTIONS.code, architecture: 'It repeats the split.' },
    };
    const answer = readResult(reviewDefinition('code'), block(value));
    expect(answer.ok === false && answer.errors[0]).toContain('architecture holds a finding');
    expect(readResult(reviewStoredDefinition('code'), block(value)).ok).toBe(true);
    expect(readResult(reviewRecoveredDefinition('code'), block(value)).ok).toBe(false);
    expect(readResult(reviewRecoveredDefinition('code'), block({ ...value, decision: 'return' })).ok).toBe(true);
    const answering = readResult(reviewAnswerDefinition('code'), block({ ...value, reason: 'It holds.' }));
    expect(answering.ok === false && answering.errors[0]).toContain('architecture holds a finding');
  });

  it('accepts decision ok when every section is checked, and reads it with the reason of the answer', () => {
    const value = { ...reviewOf('code'), decision: 'ok', reason: 'It holds.' };
    expect(readResult(reviewAnswerDefinition('code'), block(value)).ok).toBe(true);
    expect(readResult(reviewRecoveredDefinition('code'), block(value)).ok).toBe(true);
  });

  it('refuses notes in a new result, and reads a stored or recovered result with notes without them', () => {
    const withNotes = { ...reviewOf('code'), notes: ['the diff keeps the old split'] };
    const refused = readResult(reviewDefinition('code'), block(withNotes));
    expect(refused.ok === false && refused.errors[0]).toContain('notes');
    expect(readResult(reviewStoredDefinition('code'), block(withNotes))).toEqual({
      ok: true,
      value: reviewOf('code'),
    });
    expect(readResult(reviewRecoveredDefinition('code'), block(withNotes))).toEqual({
      ok: true,
      value: reviewOf('code'),
    });
    expect(resultPrompt(reviewDefinition('code'))).not.toContain('- notes');
  });

  it('reads a section as checked only when its text is checked', () => {
    expect(isChecked(' checked ')).toBe(true);
    expect(isChecked('The parser repeats the split.')).toBe(false);
  });

  it('still reads the stored result of a retired reviewer, which has no sections', () => {
    expect(readResult(reviewStoredDefinition('quality'), block(REVIEW)).ok).toBe(true);
    expect(reviewStoredDefinition('security').kind).toBe('review_security_result');
  });

  it('names a decision that is neither ok nor return', () => {
    const read = readResult(reviewDefinition('quality'), block({ ...REVIEW, decision: 'approve' }));
    expect(read.ok === false && read.errors[0]).toContain('decision');
  });

  it('names every missing field', () => {
    const read = readResult(reviewDefinition('quality'), block({}));
    expect(read.ok === false && read.errors).toHaveLength(3);
  });

  it('takes the block, not the prose that says another decision', () => {
    const text = `decision: return\n\n${block({ ...REVIEW, decision: 'ok' })}`;
    expect(readResult(reviewDefinition('quality'), text)).toMatchObject({ ok: true, value: { decision: 'ok' } });
  });

  it('lists every field with its type and description in the prompt', () => {
    const prompt = resultPrompt(reviewDefinition('security'));
    expect(prompt).toContain('- decision (one of "ok", "return", required)');
    expect(prompt).toContain('- review (string, required)');
    expect(prompt).toContain('- summary (array of string, required)');
  });

  it('lets only the requirements review say where a behavior already is', () => {
    const value = { ...REVIEW, met: ['src/readme.ts: the field'] };
    expect(readResult(reviewDefinition('requirements'), block(value))).toEqual({ ok: true, value });
    expect(resultPrompt(reviewDefinition('requirements'))).toContain('- met (array of string, optional)');
    const read = readResult(reviewDefinition('quality'), block(value));
    expect(read.ok === false && read.errors[0]).toContain('met');
    expect(resultPrompt(reviewDefinition('quality'))).not.toContain('- met');
  });

  it('throws for a name that is not a reviewer', () => {
    expect(() => reviewDefinition('report')).toThrow('not a code reviewer');
  });
});

describe('review report result', () => {
  it('reads the required parts and the optional ones', () => {
    const value = { ...REPORT, worthALook: [] };
    expect(readResult(reviewReport, block(REPORT))).toEqual({ ok: true, value: REPORT });
    expect(readResult(reviewReport, block(value))).toEqual({ ok: true, value });
  });

  it('lists every part in the prompt', () => {
    const prompt = resultPrompt(reviewReport);
    for (const field of ['line', 'done', 'worthALook', 'notes', 'risk', 'riskReason']) {
      expect(prompt).toContain(`- ${field} (`);
    }
  });

  it('names a missing part and an empty one', () => {
    const read = readResult(reviewReport, block({ ...REPORT, line: '', risk: undefined }));
    expect(read.ok === false && read.errors.map((error) => error.split(':')[0]).sort()).toEqual(['line', 'risk']);
  });
});
