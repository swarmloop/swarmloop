import type { DocumentRepository } from '../../../history/documents/document.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { planFields, withPlan } from '../../plan/record';
import { currentChange, currentPlan, holdsPlan, PLAN_KINDS, plannedFiles } from './current-plan';

const SPLIT = {
  summary: [],
  plan: [],
  questions: [],
  contract: [{ id: 'item-1', text: 'rule', owner: 'a' }],
  keep: [],
  tasks: [{ id: 'a', title: 'Add it', depends: [], files: ['a.ts', 'b.ts'], proof: 'a.spec.ts', description: 'Adds.' }],
};

/** The documents of one run in the order they were written. */
function documentsOf(...written: [string, string][]): DocumentRepository {
  const stored = written.map(([kind, body], index) => ({ id: index + 1, kind, body }));
  const latest = (kind: string) => [...stored].reverse().find((item) => item.kind === kind) ?? null;
  return {
    latestBody: async (_key: string, kind: string) => latest(kind)?.body ?? null,
    latestDocument: async (_key: string, kind: string) => latest(kind),
  } as unknown as DocumentRepository;
}

const requirements = (items: string[], decision: 'approve' | 'revise' | null = null): [string, string] => [
  'requirements',
  withPlan('{"prompt":"p"}\n', { name: 'Field', overview: 'Ship it.', items, decision }),
];
const planned = (items: string[]): [string, string] => [
  ARTIFACTS.planResult.kind,
  ARTIFACTS.planResult.format({ summary: [], plan: items, questions: [], contract: [], tasks: [], keep: [] }),
];
const improved = (items: string[]): [string, string] => [
  ARTIFACTS.planImproveResult.kind,
  ARTIFACTS.planImproveResult.format({ summary: [], plan: items, contract: [], tasks: [], keep: [] }),
];

const implemented = (plan?: string[]): [string, string] => [
  ARTIFACTS.implementationResult.kind,
  ARTIFACTS.implementationResult.format({ implementation: ['did it'], summary: [], plan }),
];
const implementImproved = (plan?: string[]): [string, string] => [
  ARTIFACTS.implementationImproveResult.kind,
  ARTIFACTS.implementationImproveResult.format({ summary: [], plan }),
];

describe('currentPlan', () => {
  it('reads the checklist an implement step corrected, newest of the four results first', async () => {
    const first = documentsOf(
      planned(['plan']),
      improved(['improved']),
      implemented(['implemented']),
      requirements(['r']),
    );
    expect((await currentPlan(first, 'K'))?.items).toEqual(['implemented']);
    const second = documentsOf(planned(['plan']), implemented(['implemented']), implementImproved(['reviewed']));
    expect((await currentPlan(second, 'K'))?.items).toEqual(['reviewed']);
  });

  it('keeps a correction when the later results carry the checklist in force', async () => {
    const documents = documentsOf(planned(['plan']), implemented(['corrected']), implementImproved(['corrected']));
    expect((await currentPlan(documents, 'K'))?.items).toEqual(['corrected']);
  });

  it('skips an implement result with no corrected checklist', async () => {
    const documents = documentsOf(planned(['plan']), implemented(['x']), implementImproved(), implemented([]));
    expect((await currentPlan(documents, 'K'))?.items).toEqual(['plan']);
  });

  it('reads the plan inside the requirements record for a run with no result', async () => {
    expect(await currentPlan(documentsOf(requirements(['old item'])), 'K')).toEqual({
      name: 'Field',
      overview: 'Ship it.',
      items: ['old item'],
      decision: null,
    });
  });

  it('reads the checklist of the plan result, with the name, overview and decision of the record', async () => {
    const documents = documentsOf(planned(['from the result']), requirements(['from the record'], 'revise'));
    expect(await currentPlan(documents, 'K')).toEqual({
      name: 'Field',
      overview: 'Ship it.',
      items: ['from the result'],
      decision: 'revise',
    });
  });

  it('prefers the newest result, so plan-improve beats the plan before it and a replayed plan beats plan-improve', async () => {
    const first = documentsOf(planned(['plan']), improved(['improved']), requirements(['record']));
    expect((await currentPlan(first, 'K'))?.items).toEqual(['improved']);
    const replayed = documentsOf(improved(['improved']), planned(['replanned']), requirements(['record']));
    expect((await currentPlan(replayed, 'K'))?.items).toEqual(['replanned']);
  });

  it('keeps the plan before it when plan-improve sent an empty plan', async () => {
    const documents = documentsOf(planned(['plan']), improved([]), requirements(['record']));
    expect((await currentPlan(documents, 'K'))?.items).toEqual(['plan']);
  });

  it('writes the items of a split result from its tasks', async () => {
    const documents = documentsOf(
      [ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(SPLIT)],
      requirements(['record']),
    );
    expect((await currentPlan(documents, 'K'))?.items).toEqual(['Add it - files: a.ts, b.ts - proof: a.spec.ts']);
  });

  it('gives null for a run with no plan', async () => {
    expect(await currentPlan(documentsOf(['requirements', '{"prompt":"p"}\n']), 'K')).toBeNull();
    expect(planFields([]).items).toEqual([]);
  });
});

describe('currentPlan with the places the plan keeps apart', () => {
  const APART = [{ file: 'src/other.ts', why: 'it does another job' }];
  const plannedApart = (items: string[], apart: typeof APART): [string, string] => [
    ARTIFACTS.planResult.kind,
    ARTIFACTS.planResult.format({ summary: [], plan: items, questions: [], contract: [], tasks: [], keep: [], apart }),
  ];

  it('carries the places the newest plan keeps apart with its checklist', async () => {
    const documents = documentsOf(plannedApart(['plan'], APART), requirements(['record']));
    expect(await currentPlan(documents, 'K')).toMatchObject({ items: ['plan'], apart: APART });
  });

  it('keeps them after an implement result corrected the checklist later', async () => {
    const documents = documentsOf(plannedApart(['plan'], APART), implemented(['corrected']));
    expect(await currentPlan(documents, 'K')).toMatchObject({ items: ['corrected'], apart: APART });
  });

  it('leaves the field out when the plan keeps none', async () => {
    expect(await currentPlan(documentsOf(planned(['plan'])), 'K')).not.toHaveProperty('apart');
  });
});

describe('holdsPlan', () => {
  const bodyOf = (...written: [string, string][]) => {
    const stored = new Map(written);
    return (kind: string) => stored.get(kind) ?? null;
  };

  it('is true for a plan in the requirements and for each result kind with items', () => {
    expect(holdsPlan(bodyOf(requirements(['r'])))).toBe(true);
    expect(holdsPlan(bodyOf(planned(['p'])))).toBe(true);
    expect(holdsPlan(bodyOf(improved(['i'])))).toBe(true);
    expect(holdsPlan(bodyOf(implemented(['x'])))).toBe(true);
    expect(holdsPlan(bodyOf(implementImproved(['y'])))).toBe(true);
    expect(holdsPlan(bodyOf([ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(SPLIT)]))).toBe(true);
  });

  it('is false for results without items and for a requirements record without a plan', () => {
    expect(holdsPlan(bodyOf())).toBe(false);
    expect(holdsPlan(bodyOf(['requirements', '{"prompt":"p"}\n']))).toBe(false);
    expect(holdsPlan(bodyOf(improved([]), implemented([]), implementImproved()))).toBe(false);
  });

  it('answers as currentPlan does for the same documents', async () => {
    const cases: [string, string][][] = [
      [],
      [requirements([])],
      [requirements(['r']), improved([])],
      [planned(['p']), implemented([])],
      [improved([]), implementImproved(['y'])],
    ];
    for (const written of cases) {
      const found = (await currentPlan(documentsOf(...written), 'K')) !== null;
      expect(holdsPlan(bodyOf(...written))).toBe(found);
    }
    expect(PLAN_KINDS).toEqual([
      'requirements',
      ARTIFACTS.planImproveResult.kind,
      ARTIFACTS.planResult.kind,
      ARTIFACTS.implementationResult.kind,
      ARTIFACTS.implementationImproveResult.kind,
    ]);
  });
});

describe('plannedFiles', () => {
  it('lists the files the items of the current plan name', async () => {
    const documents = documentsOf(
      planned(['Add it - files: a.ts, b.ts - proof: a.spec.ts', 'Docs - files: docs/x.md']),
    );
    expect(await plannedFiles(documents, 'K')).toEqual(['a.ts', 'b.ts', 'docs/x.md']);
  });

  it('gives none for a run with no plan', async () => {
    expect(await plannedFiles(documentsOf(['requirements', '{"prompt":"p"}\n']), 'K')).toEqual([]);
  });
});

describe('currentChange', () => {
  const change = (subject: string) => ({ type: 'feat' as const, subject });
  const plannedWith = (subject?: string): [string, string] => [
    ARTIFACTS.planResult.kind,
    ARTIFACTS.planResult.format({
      summary: [],
      plan: ['x'],
      questions: [],
      contract: [],
      tasks: [],
      keep: [],
      ...(subject ? { change: change(subject) } : {}),
    }),
  ];
  const improvedWith = (subject?: string): [string, string] => [
    ARTIFACTS.planImproveResult.kind,
    ARTIFACTS.planImproveResult.format({
      summary: [],
      plan: [],
      contract: [],
      tasks: [],
      keep: [],
      ...(subject ? { change: change(subject) } : {}),
    }),
  ];

  it('gives the change of the newest plan or plan-improve result that holds one', async () => {
    expect(await currentChange(documentsOf(plannedWith('Plan subject')), 'K')).toEqual(change('Plan subject'));
    expect(await currentChange(documentsOf(plannedWith('Plan subject'), improvedWith('Improved')), 'K')).toEqual(
      change('Improved'),
    );
    expect(await currentChange(documentsOf(improvedWith('Improved'), plannedWith('Newer')), 'K')).toEqual(
      change('Newer'),
    );
  });

  it('skips a newer result with no change, and gives none when no result has one', async () => {
    expect(await currentChange(documentsOf(plannedWith('Plan subject'), improvedWith()), 'K')).toEqual(
      change('Plan subject'),
    );
    expect(await currentChange(documentsOf(plannedWith()), 'K')).toBeUndefined();
  });
});
