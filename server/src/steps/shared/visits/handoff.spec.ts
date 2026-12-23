import { readFileSync } from 'fs';
import { join } from 'path';
import { CODE_REVIEWERS, STORED_REVIEWERS } from '../../../contract/steps/steps';
import { REVIEW_SECTIONS } from '../../../agent-result/definitions/review';
import { reviewKinds } from '../../../agent-result/stored-review';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import {
  appendImpact,
  appendMechanisms,
  composedReturn,
  handoffSection,
  handoffText,
  issueOf,
  latestReturnedNotes,
  mergeHandoff,
  pipelineAnswers,
  recordHandoff,
  returnedNotes,
  returnKinds,
  returnNotes,
  withDecision,
  withHandoff,
  withImpact,
  withMechanisms,
} from './handoff';

describe('issueOf', () => {
  it('gives the same problem from the same source the same id', () => {
    expect(issueOf('pipeline', 'one title', 'log\n').id).toBe(issueOf('pipeline', 'another title', 'log\n').id);
    expect(issueOf('pipeline', 't', 'log\n').id).toMatch(/^pipeline-[0-9a-f]{10}$/);
  });

  it('gives another source or another body another id', () => {
    const base = issueOf('pipeline', 't', 'log\n').id;
    expect(issueOf('quality', 't', 'log\n').id).not.toBe(base);
    expect(issueOf('pipeline', 't', 'other\n').id).not.toBe(base);
  });
});

describe('composedReturn', () => {
  const issues = [issueOf('quality', 't', 'fix it\n')];

  it('prefers the stored return, then the latest issues', () => {
    const stored = { kind: 'return', body: 'report\n' };
    const listed = { kind: 'issues', body: JSON.stringify(issues) };
    expect(composedReturn([listed, stored])).toBe('report\n');
    expect(composedReturn([listed])).toBe(returnNotes(issues).body);
  });

  it('falls back to the reviews of a run from before issues', () => {
    const documents = [
      { kind: 'review_quality', body: 'decision: return\n' },
      { kind: 'review_security', body: 'decision: ok\n' },
    ];
    expect(composedReturn(documents)).toBe('## quality\ndecision: return\n');
    expect(composedReturn([])).toBeNull();
  });

  it('takes the decision of a review from its stored result, not from the text of the document', () => {
    const result = (decision: string) => JSON.stringify({ decision, review: 'notes', summary: [] });
    const documents = [
      { kind: 'review_quality', body: 'notes\ndecision: ok\n' },
      { kind: 'review_quality_result', body: result('return') },
      { kind: 'review_security', body: 'notes\ndecision: return\n' },
      { kind: 'review_security_result', body: result('ok') },
    ];
    expect(composedReturn(documents)).toBe('## quality\nnotes\ndecision: ok\n');
  });

  it('hands on a finding of the retired quality reviewer, but not once the three reviewers reviewed after it', () => {
    const retired = [
      { id: 1, kind: 'review_quality', body: 'notes\ndecision: return\n' },
      { id: 2, kind: 'review_quality_result', body: JSON.stringify({ decision: 'return', review: 'n', summary: [] }) },
    ];
    expect(composedReturn(retired)).toBe('## quality\nnotes\ndecision: return\n');
    const sections = { quality: 'checked', security: 'checked' };
    const code = [
      { id: 4, kind: 'review_code', body: 'fine\ndecision: ok\n' },
      {
        id: 5,
        kind: 'review_code_result',
        body: JSON.stringify({ decision: 'ok', review: 'f', summary: [], sections }),
      },
    ];
    expect(composedReturn([...code, ...retired])).toBeNull();
  });

  it('holds no reviewer name literal', () => {
    const source = readFileSync(join(__dirname, 'handoff.ts'), 'utf8');
    const body = source.slice(source.indexOf('export function composedReturn'));
    for (const reviewer of CODE_REVIEWERS) {
      expect(body).not.toContain(`'${reviewer}'`);
    }
  });
});

type Stored = { id: number; kind: string; body: string; stamp?: string | null };

/** A repository that holds the given documents and reads them as the real one does: every version, or the newest of each kind. */
const repositoryOf = (stored: Stored[]): DocumentRepository =>
  ({
    listDocuments: async () => stored,
    latestDocuments: async (_runs: number[], kinds: string[]) =>
      kinds
        .map((kind) => stored.filter((document) => document.kind === kind).at(-1))
        .filter((document): document is Stored => document !== undefined)
        .sort((left, right) => left.id - right.id),
  }) as unknown as DocumentRepository;

describe('latestReturnedNotes', () => {
  const quality = { id: 1, kind: 'review_quality', body: 'notes\ndecision: return\n' };
  const code = { id: 2, kind: 'review_code', body: 'fine\ndecision: ok\n' };

  it('reads the finding of a retired reviewer from the newest document of its kind', async () => {
    expect(await latestReturnedNotes(repositoryOf([quality]), 1)).toBe('## quality\nnotes\ndecision: return\n');
  });

  it('does not hand on the stale return of a retired reviewer after the three reviewers reviewed', async () => {
    expect(await latestReturnedNotes(repositoryOf([code, quality]), 1)).toBeNull();
  });
});

describe('returnedNotes and latestReturnedNotes', () => {
  type Version = 'older' | 'newer';

  /** The body of a document of a kind the return notes are made of; a kind it does not know fails the spec. */
  function bodyOf(kind: string, version: Version): string {
    if (kind === 'return') {
      return `${version} report\n`;
    }
    if (kind === 'issues') {
      return JSON.stringify([issueOf('checks', 't', `${version} issue\n`)]);
    }
    if (kind === 'pipeline_log') {
      return `${version} log\nresult: ${version === 'older' ? 'ok' : 'fail'}`;
    }
    const name = STORED_REVIEWERS.find((reviewer) => reviewKinds(reviewer).includes(kind));
    if (name === undefined) {
      throw new Error(`no body for the kind ${kind}`);
    }
    if (kind === `review_${name}`) {
      return `${version} ${name} review\n`;
    }
    const sections = REVIEW_SECTIONS[name];
    return JSON.stringify({
      decision: version === 'older' ? 'ok' : 'return',
      review: `${version} ${name}`,
      summary: [],
      ...(sections ? { sections: Object.fromEntries(sections.map((section) => [section, 'checked'])) } : {}),
    });
  }

  function runWithout(left: string[]): DocumentRepository {
    const kinds = returnKinds().filter((kind) => !left.includes(kind));
    const stored: Stored[] = [];
    for (const version of ['older', 'newer'] as const) {
      for (const kind of kinds) {
        stored.push({ id: stored.length + 1, kind, body: bodyOf(kind, version) });
      }
    }
    return repositoryOf(stored);
  }

  async function bothReaders(left: string[]): Promise<string> {
    const repository = runWithout(left);
    const every = await returnedNotes(repository, 1);
    expect(every).not.toBeNull();
    expect(await latestReturnedNotes(repository, 1)).toBe(every);
    return every ?? '';
  }

  it('give the stored return when the run holds a document of every kind', async () => {
    expect(await bothReaders([])).toBe('newer report\n');
  });

  it('give the newest issues when the run holds no return', async () => {
    expect(await bothReaders(['return'])).toBe(returnNotes([issueOf('checks', 't', 'newer issue\n')]).body);
  });

  it('give the newest reviews and pipeline result when the run holds no return and no issues', async () => {
    const notes = await bothReaders(['return', 'issues']);
    expect(notes).toContain('newer log');
    expect(notes).not.toContain('older');
  });
});

describe('handoff storage', () => {
  it('stores JSON and renders the same ## <step> text', () => {
    const stored = mergeHandoff(mergeHandoff(null, 'plan', '- a\n'), 'implement', '- b');
    expect(JSON.parse(stored)).toEqual([
      { step: 'plan', body: '- a' },
      { step: 'implement', body: '- b' },
    ]);
    expect(handoffText(stored)).toBe('## plan\n- a\n\n## implement\n- b\n');
    expect(withHandoff([], stored)).toEqual([
      { heading: 'What previous steps did', body: '## plan\n- a\n\n## implement\n- b\n' },
    ]);
    expect(handoffSection(stored, 'implement')).toBe('- b');
    expect(handoffSection(stored, 'research')).toBe('');
  });

  it('replaces the entry of a step in place', () => {
    const stored = mergeHandoff(mergeHandoff(mergeHandoff(null, 'a', '1'), 'b', '2'), 'a', '3');
    expect(JSON.parse(stored)).toEqual([
      { step: 'a', body: '3' },
      { step: 'b', body: '2' },
    ]);
  });

  it('reads a Markdown handoff and keeps its sections when merged', () => {
    const old = '## plan\n- add the field\n\n## implement\n- changed it\n';
    expect(handoffSection(old, 'plan')).toBe('- add the field');
    expect(handoffText(old)).toBe(old);
    expect(JSON.parse(mergeHandoff(old, 'code-review', '- ok'))).toEqual([
      { step: 'plan', body: '- add the field' },
      { step: 'implement', body: '- changed it' },
      { step: 'code-review', body: '- ok' },
    ]);
  });

  it('adds no section for a null, empty or blank handoff', () => {
    for (const empty of [null, '', '  \n']) {
      expect(withHandoff([], empty)).toEqual([]);
      expect(handoffSection(empty, 'plan')).toBe('');
    }
  });

  it('stores a body with headings, colons, code and quotes whole', () => {
    const body = '- said "go": a: b\n```ts\nconst x = 1;\n```\n  ## not a step';
    const stored = mergeHandoff(null, 'implement', body);
    expect(handoffSection(stored, 'implement')).toBe(body);
    expect(handoffSection(mergeHandoff(stored, 'plan', '- x'), 'implement')).toBe(body);
  });

  it('records a handoff draft whose body is JSON', async () => {
    const documents = { latestBody: async () => null } as unknown as DocumentRepository;
    const draft = await recordHandoff(documents, 'K', 'plan', '- a');
    expect(draft.kind).toBe('handoff');
    expect(JSON.parse(draft.body)).toEqual([{ step: 'plan', body: '- a' }]);
  });
});

describe('withDecision', () => {
  it('writes the time after the task id when one is given, and leaves it out when not', () => {
    const timed = withDecision('- x', 'a', 'first\nsecond', '2026-11-19T10:00:00.000Z');
    expect(timed).toBe('- x\n\ndecisions:\n- subtask a at 2026-11-19T10:00:00.000Z: first\n  second\n');
    expect(withDecision(timed, 'b', 'plain')).toBe(`${timed}- subtask b: plain\n`);
  });
});

describe('pipelineAnswers', () => {
  const issue = issueOf('pipeline', 'billing-api test failed', 'Assertion failed\n');
  const ref = (sha: string) => `project: group/billing-api\nref: feature/x\nsha: ${sha}\n`;
  const stamped = (generation: number, sha: string): string =>
    JSON.stringify({ generation, fingerprint: ref(sha).trim() });
  const documents = (mark: Partial<Stored>, ...later: Stored[]): DocumentRepository =>
    repositoryOf([
      { id: 1, kind: 'issues', body: JSON.stringify([issue]) },
      { id: 2, kind: 'pipeline_ref', body: ref('aaa') },
      { id: 3, kind: 'unfixed_issue', body: issue.id, ...mark },
      ...later,
    ]);

  it('counts a mark for the generation and the commits it was recorded for', async () => {
    const answers = await pipelineAnswers(documents({ stamp: stamped(2, 'aaa') }), { id: 1, generation: 2 });
    expect(answers.issues).toEqual([issue]);
    expect([...answers.unfixed]).toEqual([issue.id]);
  });

  it('does not count a mark after a Replay or a Rebase raised the generation', async () => {
    const answers = await pipelineAnswers(documents({ stamp: stamped(2, 'aaa') }), { id: 1, generation: 3 });
    expect(answers.issues).toEqual([issue]);
    expect(answers.unfixed.size).toBe(0);
  });

  it('does not count a mark once the pipeline ref names another commit', async () => {
    const later = { id: 4, kind: 'pipeline_ref', body: ref('bbb') };
    const answers = await pipelineAnswers(documents({ stamp: stamped(2, 'aaa') }, later), { id: 1, generation: 2 });
    expect(answers.unfixed.size).toBe(0);
  });

  it('keeps counting a mark after a re-run of the same commits added its started attempts to the pipeline ref', async () => {
    const rerun = { id: 4, kind: 'pipeline_ref', body: `${ref('aaa')}rerun: group/billing-api 9 2\n` };
    const answers = await pipelineAnswers(documents({ stamp: stamped(2, 'aaa') }, rerun), { id: 1, generation: 2 });
    expect([...answers.unfixed]).toEqual([issue.id]);
  });

  it('does not count a mark with no stamp', async () => {
    const answers = await pipelineAnswers(documents({ stamp: null }), { id: 1, generation: 2 });
    expect(answers.unfixed.size).toBe(0);
  });
});

describe('Impact and Mechanisms sections', () => {
  const SECTIONS = [{ heading: 'Requirements', body: 'R1' }];

  it('adds a Mechanisms section to the sections, and nothing when the text is empty', () => {
    expect(withMechanisms(SECTIONS, '- stored | a.ts | one reader | none\n')).toEqual([
      ...SECTIONS,
      { heading: 'Mechanisms', body: '- stored | a.ts | one reader | none\n' },
    ]);
    expect(withMechanisms(SECTIONS, '')).toEqual(SECTIONS);
    expect(withMechanisms(SECTIONS, null)).toEqual(SECTIONS);
  });

  it('appends a Mechanisms section to a prompt, and leaves the prompt as it is when the text is empty', () => {
    expect(appendMechanisms('Plan it.', '- stored | a.ts | one reader | none\n')).toBe(
      'Plan it.\n\nMechanisms:\n- stored | a.ts | one reader | none',
    );
    expect(appendMechanisms('Plan it.', ' ')).toBe('Plan it.');
  });

  it('keeps the Impact section as it was', () => {
    expect(withImpact(SECTIONS, '- stop | stop.tsx | kept\n')).toEqual([
      ...SECTIONS,
      { heading: 'Impact', body: '- stop | stop.tsx | kept\n' },
    ]);
    expect(withImpact(SECTIONS, null)).toEqual(SECTIONS);
    expect(appendImpact('Plan it.', '- stop | stop.tsx | kept\n')).toBe(
      'Plan it.\n\nImpact:\n- stop | stop.tsx | kept',
    );
    expect(appendImpact('Plan it.', null)).toBe('Plan it.');
  });
});
