import type { DocumentRepository } from '../../../history/documents/document.repository';
import { ARTIFACTS } from '../../contract/artifacts';
import { MergeMarks } from './merge-marks';

/** A run whose documents are a plan with the given items, and its commit note and merged files when given. */
function marks(items: string[], commit: string | null = null, merged: string | null = null): MergeMarks {
  const body = ARTIFACTS.planResult.format({
    summary: [],
    plan: items,
    questions: [],
    contract: [],
    tasks: [],
    keep: [],
  });
  const documents = {
    latestBody: async (_key: string, kind: string) => {
      if (kind === ARTIFACTS.planResult.kind) return body;
      if (kind === ARTIFACTS.mergedFiles.kind) return merged;
      return kind === ARTIFACTS.commit.kind ? commit : null;
    },
    latestDocument: async (_key: string, kind: string) =>
      kind === ARTIFACTS.planResult.kind ? { id: 1, kind, body } : null,
  } as unknown as DocumentRepository;
  return new MergeMarks(documents);
}

describe('MergeMarks.subtaskMarks', () => {
  it('names the merged files of a part outside its planned files, with the repositories of its run', async () => {
    const part = marks(['Do it - proof: x'], null, 'web/src/a.ts\napi/src/b.ts');
    expect(await part.subtaskMarks('K', { files: ['src/a.ts'] }, ['web', 'api'])).toEqual([
      'its merge request changed files outside its plan: api/src/b.ts',
    ]);
  });
});

describe('MergeMarks.taskMarks', () => {
  it('names a commit path with its repository when the run has several, though only one of them merged', async () => {
    const one = marks(['Do it - proof: x'], 'web\tsrc/a.ts');
    expect(await one.taskMarks('K', { files: ['web/src/a.ts'] }, ['web', 'api'])).toEqual([]);
  });
});

describe('MergeMarks.outsideOwn', () => {
  const changed = ['a.ts', 'b.spec.ts', 'src/x.ts'];

  it("names the files outside a task's listed files", async () => {
    expect(await marks(['Do it - proof: x']).outsideOwn('K', { files: ['a.ts'] }, changed, [])).toEqual([
      'b.spec.ts',
      'src/x.ts',
    ]);
  });

  it("reads the plan's files for a run without listed files", async () => {
    const plan = marks(['Do it - files: a.ts, b.spec.ts - proof: b.spec.ts']);
    expect(await plan.outsideOwn('K', { files: [] }, changed, [])).toEqual(['src/x.ts']);
  });

  it('counts a folder entry as inside', async () => {
    expect(await marks(['Do it - proof: x']).outsideOwn('K', { files: ['src/', 'a.ts'] }, changed, [])).toEqual([
      'b.spec.ts',
    ]);
  });

  it('gives none when nothing is planned', async () => {
    expect(await marks(['Do it - proof: b.spec.ts']).outsideOwn('K', { files: [] }, changed, [])).toEqual([]);
  });

  it('matches a file of the one repository of the run that the plan names with its name in front', async () => {
    const planned = marks(['Do it - proof: x']);
    expect(await planned.outsideOwn('K', { files: ['web/a.ts', 'web/src/'] }, changed, ['web'])).toEqual(['b.spec.ts']);
  });

  it('counts a file of another repository as outside when the run has several', async () => {
    const several = marks(['Do it - proof: x']);
    expect(await several.outsideOwn('K', { files: ['web/a.ts'] }, ['web/a.ts', 'api/a.ts'], ['web', 'api'])).toEqual([
      'api/a.ts',
    ]);
  });

  it('matches a planned entry that names no repository with the merged file of one repository of several', async () => {
    const planned = marks(['Do it - proof: x']);
    expect(await planned.outsideOwn('K', { files: ['src/a.ts'] }, ['web/src/a.ts'], ['web', 'api'])).toEqual([]);
  });

  it('keeps a planned file inside when a second repository is added to a run whose files were written for one', async () => {
    const planned = marks(['Do it - proof: x']);
    expect(await planned.outsideOwn('K', { files: ['src/a.ts'] }, ['src/a.ts'], ['web'])).toEqual([]);
    expect(await planned.outsideOwn('K', { files: ['src/a.ts'] }, ['web/src/a.ts'], ['web', 'api'])).toEqual([]);
  });

  it('counts a planned unnamed file inside for each repository of several that merged it', async () => {
    const planned = marks(['Do it - proof: x']);
    const changed = ['web/src/a.ts', 'api/src/a.ts', 'api/other.ts'];
    expect(await planned.outsideOwn('K', { files: ['src/a.ts'] }, changed, ['web', 'api'])).toEqual(['api/other.ts']);
  });
});
