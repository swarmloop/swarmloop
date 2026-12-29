import { renderImpact, renderMechanisms, renderQuestions } from './record';

describe('renderImpact', () => {
  it('writes one bar-separated bullet per capability', () => {
    expect(renderImpact([{ capability: 'live agent log', file: 'step-documents.tsx', status: 'unreachable' }])).toBe(
      '- live agent log | step-documents.tsx | unreachable\n',
    );
  });

  it('writes nothing for an empty list', () => {
    expect(renderImpact([])).toBe('');
  });
});

describe('renderQuestions', () => {
  it('writes one bullet per question', () => {
    expect(renderQuestions(['a?', 'b?'])).toBe('- a?\n- b?\n');
  });

  it('writes nothing when there is no question', () => {
    expect(renderQuestions([])).toBe('');
  });
});

describe('renderMechanisms', () => {
  it('writes one bar-separated bullet per mechanism with its owners, rule and reuse', () => {
    expect(
      renderMechanisms([
        {
          name: 'stored results',
          owner: ['a.ts', 'b.ts'],
          rule: 'one reader per stored result',
          reuse: [
            { job: 'render impact', place: 'record.ts' },
            { job: 'read a body', place: 'reads.ts' },
          ],
        },
      ]),
    ).toBe(
      '- stored results | a.ts, b.ts | one reader per stored result | render impact in record.ts; read a body in reads.ts\n',
    );
  });

  it('writes none for an empty owner list or an empty reuse list', () => {
    expect(renderMechanisms([{ name: 'log', owner: [], rule: 'one log', reuse: [] }])).toBe(
      '- log | none | one log | none\n',
    );
  });

  it('appends the reason of a new mechanism', () => {
    expect(renderMechanisms([{ name: 'audit', owner: [], rule: 'one log', new: true, why: 'no log exists' }])).toBe(
      '- audit | none | one log | none | new: no log exists\n',
    );
  });

  it('writes nothing for an empty or missing list', () => {
    expect(renderMechanisms([])).toBe('');
    expect(renderMechanisms()).toBe('');
  });

  it('writes the other places of the job after its reuse, one also done in entry each', () => {
    expect(
      renderMechanisms([
        {
          name: 'live log',
          owner: ['a.ts'],
          rule: 'one log',
          reuse: [],
          also: [
            { file: 'b.ts', symbol: 'readLog' },
            { file: 'c.ts', symbol: 'tailLog' },
          ],
        },
      ]),
    ).toBe('- live log | a.ts | one log | none | also done in b.ts readLog; also done in c.ts tailLog\n');
  });

  it('writes a stored mechanism without also as before', () => {
    expect(renderMechanisms([{ name: 'log', owner: ['a.ts'], rule: 'one log', also: [] }])).toBe(
      '- log | a.ts | one log | none\n',
    );
  });
});
