import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { repositoryDatabase } from '../../history/repository.spec-helpers';
import { reportOf } from '../../testing/query-count.spec-helpers';
import { ARTIFACTS } from './artifacts';
import { declaredKinds, HeldInputs, InputReader } from './input-reader';
import type { InputSpec } from './step-contract';

/** An in-memory store: the latest body of a kind wins, and each document gets the next id. */
function store(initial: Record<string, string> = {}) {
  const rows: { id: number; kind: string; body: string }[] = Object.entries(initial).map(([kind, body], index) => ({
    id: index + 1,
    kind,
    body,
  }));
  const latest = (kind: string) => [...rows].reverse().find((row) => row.kind === kind) ?? null;
  const documents = {
    latestBody: async (_key: string, kind: string) => latest(kind)?.body ?? null,
    latestDocument: async (_key: string, kind: string) => latest(kind),
  };
  return { rows, reader: new InputReader(documents as unknown as DocumentRepository) };
}

const held = (bodies: Record<string, string>) => new HeldInputs(null, new Map(Object.entries(bodies)));

const SPEC = {
  repos: { artifact: ARTIFACTS.repos, need: 'start' },
  requirements: { artifact: ARTIFACTS.requirements, need: 'run' },
  commit: { artifact: ARTIFACTS.commit, need: 'optional' },
  ciSkip: { artifact: ARTIFACTS.ciSkip, need: 'optional', late: true },
} as const satisfies InputSpec;

describe('held inputs', () => {
  it('parses each input through its codec, in the order of the spec, and leaves a late input alone', () => {
    const input = held({ repos: 'demo\n\n billing \n', requirements: '{}', ci_skip: 'skip\n' }).inputs(SPEC);
    expect(input).toEqual({ repos: ['demo', 'billing'], requirements: '{}', commit: null });
    expect(Object.keys(input)).toEqual(['repos', 'requirements', 'commit']);
  });

  it('fails with "<kind> is missing" when a run input is absent', () => {
    expect(() => held({ repos: 'demo\n' }).inputs(SPEC)).toThrow('requirements is missing');
    expect(() => held({ repos: 'demo\n' }).inputs(SPEC)).toThrow(expect.objectContaining({ code: 'INPUT_MISSING' }));
  });

  it('gives null for a start or optional input that is absent, and keeps a blank body', () => {
    expect(held({ requirements: '' }).inputs(SPEC)).toEqual({ repos: null, requirements: '', commit: null });
  });

  it('names the first kind of a need with no document, and counts a stored empty body as present', () => {
    const spec = {
      requirements: { artifact: ARTIFACTS.requirements, need: 'start' },
      repos: { artifact: ARTIFACTS.repos, need: 'start' },
      commit: { artifact: ARTIFACTS.commit, need: 'run' },
    } as const satisfies InputSpec;
    expect(held({}).missing(spec, 'start')).toBe('requirements');
    expect(held({ requirements: '' }).missing(spec, 'start')).toBe('repos');
    expect(held({ requirements: '', repos: '' }).missing(spec, 'start')).toBeNull();
    expect(held({}).missing(spec, 'run')).toBe('commit');
    expect(held({}).missing(spec, 'optional')).toBeNull();
  });

  it('lists the kinds of a spec once each, in its order, for the entries that pass the filter', () => {
    expect(declaredKinds(SPEC)).toEqual(['repos', 'requirements', 'commit', 'ci_skip']);
    expect(declaredKinds(SPEC, (entry) => !entry.late)).toEqual(['repos', 'requirements', 'commit']);
    expect(declaredKinds({ ...SPEC, again: SPEC.repos }, (entry) => entry.need === 'start')).toEqual(['repos']);
  });
});

describe('input reader', () => {
  it('rereads one kind, null when nothing is stored', async () => {
    const { reader, rows } = store();
    expect(await reader.reread('K', ARTIFACTS.ciSkip)).toBeNull();
    rows.push({ id: 1, kind: 'ci_skip', body: 'skip\n' });
    expect(await reader.reread('K', ARTIFACTS.ciSkip)).toBe('skip\n');
  });

  it('tells whether a kind was stored after another', async () => {
    const { reader, rows } = store();
    expect(await reader.newer('K', ARTIFACTS.ciRerun, ARTIFACTS.commit)).toBe(false);
    rows.push({ id: 1, kind: 'ci_rerun', body: '1' });
    expect(await reader.newer('K', ARTIFACTS.ciRerun, ARTIFACTS.commit)).toBe(true);
    rows.push({ id: 2, kind: 'commit', body: 'a.ts\n' });
    expect(await reader.newer('K', ARTIFACTS.ciRerun, ARTIFACTS.commit)).toBe(false);
    rows.push({ id: 3, kind: 'ci_rerun', body: '2' });
    expect(await reader.newer('K', ARTIFACTS.ciRerun, ARTIFACTS.commit)).toBe(true);
  });

  it('reads a late research result through its codec', async () => {
    const value = { summary: ['why'], questions: [], impact: [] };
    const { reader } = store({ research_result: JSON.stringify(value) });
    expect(await reader.reread('K', ARTIFACTS.researchResult)).toEqual({ ...value, mechanisms: [] });
  });
});

describe('a step start read', () => {
  const FIVE = {
    repos: { artifact: ARTIFACTS.repos, need: 'start' },
    requirements: { artifact: ARTIFACTS.requirements, need: 'run' },
    commit: { artifact: ARTIFACTS.commit, need: 'optional' },
    ciSkip: { artifact: ARTIFACTS.ciSkip, need: 'optional' },
    ciRerun: { artifact: ARTIFACTS.ciRerun, need: 'optional' },
  } as const satisfies InputSpec;
  const STEP = { kind: 'step', name: 'step implement' } as const;

  it('reads the run and the five declared documents in two statements, and only the documents when the run is held', async () => {
    const db = await repositoryDatabase();
    try {
      const run = await db.app.get(RunRepository).openWaiting('PROJ-1', '/target');
      const documents = db.app.get(DocumentRepository);
      await documents.putDocument(run, 'repos', 'demo\n');
      await documents.putDocument(run, 'requirements', '{}');
      await documents.putDocument(run, 'commit', 'a.ts\n');
      const reader = new InputReader(documents);
      const kinds = declaredKinds(FIVE);

      const start = await reportOf(STEP, () => reader.hold(db.app.get(RunRepository), 'PROJ-1', kinds));
      const visit = await reportOf(STEP, () => reader.holdOf(run, kinds));

      expect(start.report.statements).toHaveLength(2);
      expect(start.result.run?.key).toBe('PROJ-1');
      expect(start.result.inputs(FIVE)).toEqual({
        repos: ['demo'],
        requirements: '{}',
        commit: 'a.ts\n',
        ciSkip: null,
        ciRerun: null,
      });
      expect(start.result.missing(FIVE, 'start')).toBeNull();
      expect(visit.report.statements).toHaveLength(1);
      expect(visit.result.body('repos')).toBe('demo\n');
    } finally {
      await db.close();
    }
  });
});
