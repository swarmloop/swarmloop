import { readResult } from '../../read-result';
import { resultPrompt } from '../../result-prompt';
import { block } from '../../result.spec-helpers';
import { implementationAfterReview, implementationFor } from './implementation';
import { implementationImproveAfterReview, implementationImproveFor } from './improve';

const VALID = { implementation: ['changed'], summary: ['why'] };
const HANDED = {
  question: 'Cursor or page number?',
  decisions: [{ item: 'cursor', text: 'opaque string' }],
  outOfScope: [{ what: 'the cache', needed: false, files: ['server/cache.ts'] }],
};

describe.each([
  ['implementation', implementationFor, implementationAfterReview],
  ['implementation-improve', implementationImproveFor, implementationImproveAfterReview],
])('the %s result a subtask hands back', (_name, asked, stored) => {
  it('tells a subtask about question, decisions and outOfScope, and reads them', () => {
    const subtask = asked({ subtask: true, review: false });
    const prompt = resultPrompt(subtask);
    expect(prompt).toContain('decisions');
    expect(prompt).toContain('outOfScope');
    expect(readResult(subtask, block({ ...VALID, ...HANDED }))).toMatchObject({ ok: true });
  });

  it('gives a run that is not a subtask the schema it had: its question, no decisions', () => {
    const plain = asked({ subtask: false, review: false });
    expect(resultPrompt(plain)).toContain('question');
    expect(resultPrompt(plain)).not.toContain('outOfScope');
    expect(readResult(plain, block({ ...VALID, question: 'x' }))).toMatchObject({ ok: true });
    expect(readResult(plain, block({ ...VALID, ...HANDED })).ok).toBe(false);
  });

  it('asks for rejected only after a review, and reads every field in the stored kind', () => {
    expect(resultPrompt(asked({ subtask: false, review: true }))).toContain('rejected');
    expect(resultPrompt(asked({ subtask: false, review: false }))).not.toContain('rejected');
    expect(readResult(stored, block({ ...VALID, ...HANDED, rejected: [] }))).toMatchObject({ ok: true });
  });

  it('reads a stored entry of outOfScope from before files existed, and refuses it when asked', () => {
    const old = { ...VALID, outOfScope: [{ what: 'the cache', needed: false }] };
    expect(readResult(stored, block(old))).toMatchObject({
      ok: true,
      value: { outOfScope: [{ what: 'the cache', needed: false, files: [] }] },
    });
    expect(readResult(asked({ subtask: true, review: false }), block(old)).ok).toBe(false);
  });
});

describe('the render request of an implement result', () => {
  const asked = implementationFor({ subtask: false, review: false, render: true });

  it('is asked and read only when the plan touches a screen', () => {
    expect(resultPrompt(asked)).toContain('render');
    expect(readResult(asked, block({ ...VALID, render: ['overview'] }))).toMatchObject({ ok: true });
    const without = implementationFor({ subtask: false, review: false });
    expect(resultPrompt(without)).not.toContain('render');
    expect(readResult(without, block({ ...VALID, render: ['overview'] })).ok).toBe(false);
  });

  it('is read in the stored kind', () => {
    expect(readResult(implementationAfterReview, block({ ...VALID, render: ['overview'] }))).toMatchObject({
      ok: true,
    });
  });

  it.each([['overview'], [[1]]])('refuses %j', (render) => {
    expect(readResult(asked, block({ ...VALID, render })).ok).toBe(false);
  });
});
