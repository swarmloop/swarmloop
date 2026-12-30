import { readResult } from '../../read-result';
import { resultPrompt } from '../../result-prompt';
import { block } from '../../result.spec-helpers';
import { research, researchFor } from './research';

const VALID = {
  summary: ['chose catalog-api'],
  questions: ['which field is optional?'],
  impact: [{ capability: 'stop button', file: 'stop.tsx', status: 'removed (named)' }],
  needs: [{ id: 'http-retry', what: 'the retry policy' }],
};

describe('research result', () => {
  it('reads a valid block', () => {
    expect(readResult(research, block(VALID))).toEqual({ ok: true, value: { ...VALID, mechanisms: [] } });
  });

  it('leaves needs out', () => {
    const { needs: _needs, ...without } = VALID;
    expect(readResult(research, block(without))).toEqual({ ok: true, value: { ...without, mechanisms: [] } });
  });

  it('reads a title, and a result without one', () => {
    expect(readResult(research, block({ ...VALID, title: 'Fix the list' }))).toEqual({
      ok: true,
      value: { ...VALID, title: 'Fix the list', mechanisms: [] },
    });
    expect(readResult(researchFor(true, false), block({ ...VALID, questions: [], title: 'Fix the list' })).ok).toBe(
      true,
    );
    expect(readResult(researchFor(false, false), block({ ...VALID, requirements: [{ id: 'R1', text: 'a' }] })).ok).toBe(
      true,
    );
    expect(resultPrompt(researchFor(false, false))).toContain('A short title for the run');
  });

  it('reads a stored result that has no requirements', () => {
    expect(readResult(research, block(VALID))).toMatchObject({ ok: true });
  });

  it('requires at least one requirement of a run that is not a subtask', () => {
    expect(readResult(researchFor(false, false), block(VALID)).ok).toBe(false);
    expect(readResult(researchFor(false, false), block({ ...VALID, requirements: [] })).ok).toBe(false);
    expect(readResult(researchFor(false, false), block({ ...VALID, requirements: [{ id: 'R1', text: 'a' }] })).ok).toBe(
      true,
    );
  });

  it('does not ask a subtask for requirements and reads an answer that sends them', () => {
    const asked = { ...VALID, questions: [] };
    expect(readResult(researchFor(true, false), block(asked)).ok).toBe(true);
    expect(readResult(researchFor(true, false), block({ ...asked, requirements: [{ id: 'R1', text: 'a' }] })).ok).toBe(
      true,
    );
    expect(resultPrompt(researchFor(true, false))).not.toContain('- requirements (');
    expect(resultPrompt(researchFor(false, false))).toContain('requirements');
  });

  it('offers checkPages only to a project with screens, to a subtask too, and does not require it', () => {
    const run = { ...VALID, requirements: [{ id: 'R1', text: 'a' }], checkPages: ['run'] };
    const task = { ...VALID, questions: [], checkPages: ['run'] };
    expect(readResult(researchFor(false, true), block(run)).ok).toBe(true);
    expect(readResult(researchFor(false, true), block({ ...run, checkPages: [] })).ok).toBe(true);
    expect(readResult(researchFor(false, true), block({ ...run, checkPages: 'run' })).ok).toBe(false);
    expect(readResult(researchFor(false, true), block({ ...VALID, requirements: [{ id: 'R1', text: 'a' }] })).ok).toBe(
      true,
    );
    expect(readResult(researchFor(true, true), block(task)).ok).toBe(true);
    expect(resultPrompt(researchFor(true, true))).toContain('checkPages');
    expect(resultPrompt(researchFor(false, true))).toContain('explicitly asks to check');
    expect(readResult(researchFor(false, false), block(run)).ok).toBe(false);
    expect(readResult(researchFor(true, false), block(task)).ok).toBe(false);
    expect(resultPrompt(researchFor(false, false))).not.toContain('checkPages');
    expect(readResult(research, block({ ...VALID, checkPages: ['run'] })).ok).toBe(true);
  });

  it('offers checkAnswers only to a project with screens, to a subtask too, and reads a status number or empty', () => {
    const refused = { page: 'run', method: 'GET', path: '/runs/1?tab=x', status: 403 };
    const empty = { ...refused, status: 'empty' };
    const run = { ...VALID, requirements: [{ id: 'R1', text: 'a' }], checkAnswers: [refused, empty] };
    const task = { ...VALID, questions: [], checkAnswers: [refused] };
    expect(readResult(researchFor(false, true), block(run))).toMatchObject({
      ok: true,
      value: { checkAnswers: [refused, empty] },
    });
    expect(readResult(researchFor(true, true), block(task)).ok).toBe(true);
    expect(readResult(researchFor(false, false), block(run)).ok).toBe(false);
    expect(readResult(researchFor(true, false), block(task)).ok).toBe(false);
    expect(readResult(research, block({ ...VALID, checkAnswers: [refused] })).ok).toBe(true);
    expect(
      readResult(researchFor(false, true), block({ ...run, checkAnswers: [{ ...refused, status: 'maybe' }] })).ok,
    ).toBe(false);
    expect(resultPrompt(researchFor(true, true))).toContain('checkAnswers');
    expect(resultPrompt(researchFor(false, false))).not.toContain('checkAnswers');
  });

  it('rejects any other unknown key of a subtask answer, so no stored result fails the stored kind', () => {
    expect(readResult(researchFor(true, false), block({ ...VALID, questions: [], stray: 1 })).ok).toBe(false);
    expect(readResult(researchFor(true, false), block({ ...VALID, questions: [], requirements: 'x' })).ok).toBe(false);
  });

  it('names a status that is not one of the four', () => {
    const read = readResult(research, block({ ...VALID, impact: [{ capability: 'a', file: 'f', status: 'maybe' }] }));
    expect(read.ok).toBe(false);
    expect(read.ok === false && read.errors[0]).toContain('impact.0.status');
  });

  it('names a missing capability', () => {
    const read = readResult(research, block({ ...VALID, impact: [{ file: 'f', status: 'kept' }] }));
    expect(read.ok === false && read.errors).toEqual(['impact.0.capability: "impact[0].capability" is required']);
  });

  it('names a missing block', () => {
    expect(readResult(research, 'no block here').ok).toBe(false);
  });

  it('keeps colons, nested lists, numbered lines, blank lines and code whole', () => {
    const text = 'is a: b?\n  - nested\n1. first\n\n```ts\nconst a = { b: 1 };\n```';
    const value = { ...VALID, questions: [text], impact: [{ capability: text, file: 'a: b.ts', status: 'kept' }] };
    expect(readResult(research, block(value))).toEqual({ ok: true, value: { ...value, mechanisms: [] } });
  });
});

describe('what a subtask hands back in its research result', () => {
  const { questions: _questions, ...asked } = VALID;
  const handBack = {
    question: 'which field is optional?',
    decisions: [{ item: 'retry-policy', text: 'three tries' }],
    outOfScope: [{ what: 'the cache', needed: false, files: ['server/cache.ts'] }],
  };

  it('asks question, decisions and outOfScope of a subtask, in place of questions', () => {
    const prompt = resultPrompt(researchFor(true, false));
    expect(prompt).toContain('question');
    expect(prompt).toContain('decisions');
    expect(prompt).toContain('outOfScope');
    expect(prompt).not.toContain('questions');
    expect(readResult(researchFor(true, false), block({ ...asked, ...handBack }))).toEqual({
      ok: true,
      value: { ...asked, ...handBack, mechanisms: [] },
    });
  });

  it('reads a stored entry of outOfScope from before files existed, and refuses it when asked', () => {
    const old = { ...asked, outOfScope: [{ what: 'the cache', needed: false }] };
    expect(readResult(research, block({ ...old, questions: [] }))).toMatchObject({
      ok: true,
      value: { outOfScope: [{ what: 'the cache', needed: false, files: [] }] },
    });
    expect(readResult(researchFor(true, false), block(old)).ok).toBe(false);
  });

  it('does not tell a run that is not a subtask about them', () => {
    const prompt = resultPrompt(researchFor(false, false));
    expect(prompt).toContain('questions');
    expect(prompt).not.toContain('outOfScope');
    expect(
      readResult(researchFor(false, false), block({ ...VALID, requirements: [{ id: 'R1', text: 'a' }], ...handBack }))
        .ok,
    ).toBe(false);
  });

  it('refuses questions that a subtask fills in, and reads an empty list', () => {
    expect(readResult(researchFor(true, false), block(VALID)).ok).toBe(false);
    expect(readResult(researchFor(true, false), block({ ...asked, questions: [] })).ok).toBe(true);
  });

  it('reads the stored result of a subtask that has no questions, and of an old run that has them', () => {
    expect(readResult(research, block({ ...asked, ...handBack }))).toMatchObject({ ok: true });
    expect(readResult(research, block(VALID))).toEqual({ ok: true, value: { ...VALID, mechanisms: [] } });
  });
});

describe('research mechanisms', () => {
  const MECHANISM = {
    name: 'stored results',
    owner: ['steps/shared/requirement-reads/research-reads.ts'],
    rule: 'one reader per stored result',
    reuse: [{ job: 'render the impact list', place: 'steps/research/record.ts renderImpact' }],
  };

  it('reads an entry with owner, rule and reuse, and defaults a missing reuse to []', () => {
    const { reuse: _reuse, ...bare } = MECHANISM;
    expect(readResult(research, block({ ...VALID, mechanisms: [MECHANISM] }))).toEqual({
      ok: true,
      value: { ...VALID, mechanisms: [{ ...MECHANISM, new: false, also: [] }] },
    });
    expect(readResult(research, block({ ...VALID, mechanisms: [bare] }))).toMatchObject({
      ok: true,
      value: { mechanisms: [{ ...bare, reuse: [], new: false }] },
    });
  });

  it('refuses a new mechanism without why and accepts one with why', () => {
    const fresh = { name: 'audit log', owner: [], rule: 'one writer per log' };
    expect(readResult(research, block({ ...VALID, mechanisms: [{ ...fresh, new: true }] })).ok).toBe(false);
    expect(
      readResult(research, block({ ...VALID, mechanisms: [{ ...fresh, new: true, why: 'no log exists' }] })).ok,
    ).toBe(true);
    expect(readResult(research, block({ ...VALID, mechanisms: [fresh] })).ok).toBe(true);
  });

  it('reads the also places of a mechanism, and a stored entry without them as []', () => {
    const also = [{ file: 'server/src/b.ts', symbol: 'readLog' }];
    expect(readResult(research, block({ ...VALID, mechanisms: [{ ...MECHANISM, also }] }))).toMatchObject({
      ok: true,
      value: { mechanisms: [{ also }] },
    });
    const { reuse: _reuse, ...stored } = MECHANISM;
    expect(readResult(research, block({ ...VALID, mechanisms: [stored] }))).toMatchObject({
      ok: true,
      value: { mechanisms: [{ also: [] }] },
    });
  });

  it('reads a result with no mechanisms as []', () => {
    expect(readResult(research, block(VALID))).toMatchObject({ ok: true, value: { mechanisms: [] } });
    const run = { ...VALID, requirements: [{ id: 'R1', text: 'a' }] };
    expect(readResult(researchFor(false, false), block(run))).toMatchObject({ ok: true, value: { mechanisms: [] } });
  });

  it('keeps mechanisms in the subtask variant', () => {
    const task = { ...VALID, questions: [], mechanisms: [MECHANISM] };
    expect(readResult(researchFor(true, false), block(task))).toMatchObject({
      ok: true,
      value: { mechanisms: [MECHANISM] },
    });
  });
});
