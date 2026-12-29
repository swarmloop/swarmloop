import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { REASON, SKIPPED_NOTE, type MergeOutcome } from '../../contract/states/run-state';
import { actionsFor } from '../../contract/commands/run-actions';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import {
  child,
  KEY,
  mergeWorld,
  opened,
  seedMergeParent,
  task,
} from '../../steps/implement/split-implement.spec-helpers';
import { SubtaskOps } from '../../steps/shared/subtasks/subtask-ops';
import { SubtaskPort } from './port';
import type { TestApp } from '../../testing/test-app';
import { EpicLeftovers } from './epic-leftovers';
import { watchRunReads } from '../../testing/run-reads.spec-helpers';

const MERGED: MergeOutcome = { merged: { demo: { sha: 'abc', by: 'queue', at: '2026-05-01T10:00:00Z', url: null } } };
const CLOSED: MergeOutcome = { closed: { repo: 'demo', by: 'grace', at: '2026-05-02T08:00:00Z' } };

describe('EpicLeftovers', () => {
  let app: TestApp;

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const folders = (key: string) => [
    join(app.root, 'worktrees', key),
    join(app.root, 'data', 'runs', key, 'agent-state'),
    join(app.root, 'worktrees', '.tmp', key),
  ];

  /** An epic with a waiting task a, a failed task b and a merged task c, each with an open merge request and folders. */
  async function endedEpic(outcome: MergeOutcome | 'skipped') {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b'), task('c')]);
    const runs = app.app.get(RunRepository);
    const ids = { a: 1, b: 2, c: 3 };
    for (const [id, iid] of Object.entries(ids)) {
      await opened(app, built.host, id, { demo: iid });
      for (const folder of folders(`${KEY}-${id}`)) mkdirSync(folder, { recursive: true });
    }
    const failed = await child(app, 'b');
    writeRunState(failed, { status: 'failed', currentStep: 'commit' });
    await storeRun(runs, failed);
    const merged = await child(app, 'c');
    writeRunState(merged, { status: 'done', currentStep: 'done', merge: MERGED });
    await storeRun(runs, merged);
    const parent = (await runs.findRun(KEY))!;
    const list = [
      { ...task('a'), status: 'skipped', note: 'nothing left to do' },
      { ...task('b'), note: 'b waits for flaky-detect' },
      { ...task('c'), status: 'merged' },
    ];
    await app.app.get(DocumentRepository).putDocument(parent, 'subtasks', `${JSON.stringify(list)}\n`);
    writeRunState(
      parent,
      outcome === 'skipped'
        ? { status: 'done', currentStep: 'done', reason: { code: REASON.skipped, message: SKIPPED_NOTE } }
        : { status: 'done', currentStep: 'done', merge: outcome },
    );
    await storeRun(runs, parent);
    return built.host;
  }

  const leftovers = (claimed: (key: string) => boolean = () => false) =>
    new EpicLeftovers(app.app.get(RunRepository), app.app.get(DocumentRepository), app.app.get(SubtaskOps), claimed);
  const pass = () => leftovers().run();

  it('closes the waiting and the failed task of a merged epic and leaves the merged one alone', async () => {
    const host = await endedEpic(MERGED);

    await pass();

    const a = await child(app, 'a');
    const b = await child(app, 'b');
    expect([storedState(a).outcome, storedState(a).reason?.message, a.workspace]).toEqual([
      'skipped',
      'skipped by its epic: nothing left to do',
      'removed',
    ]);
    expect([storedState(b).outcome, storedState(b).reason?.message, b.workspace]).toEqual([
      'skipped',
      'skipped by its epic: nothing left to do',
      'removed',
    ]);
    expect(actionsFor('done', REASON.skipped, { outcome: 'skipped' })).toEqual([]);
    expect(host.closed).toEqual([1, 2]);
    for (const id of ['a', 'b']) {
      expect(folders(`${KEY}-${id}`).map((folder) => existsSync(folder))).toEqual([false, false, false]);
    }
    const c = await child(app, 'c');
    expect([storedState(c).outcome, c.workspace]).toEqual(['merged', null]);
    expect(folders(`${KEY}-c`).map((folder) => existsSync(folder))).toEqual([true, true, true]);
  });

  it('gives the progress note of a task that was not skipped no place in the reason', async () => {
    await endedEpic(MERGED);

    await pass();

    expect(storedState(await child(app, 'b')).reason?.message).toBe('skipped by its epic: nothing left to do');
  });

  it('leaves a child as it was when its stop fails, and closes it on the next pass', async () => {
    const host = await endedEpic(MERGED);
    const before = storedState(await child(app, 'a')).state;
    jest.spyOn(app.app.get(SubtaskPort), 'skipping').mockImplementationOnce(() => {
      throw new Error('no skip');
    });

    await pass();

    expect([storedState(await child(app, 'a')).state, host.closed]).toEqual([before, [2]]);
    await pass();
    expect([storedState(await child(app, 'a')).outcome, host.closed]).toEqual(['skipped', [2, 1]]);
  });

  it('ends the parts of a skipped epic on a later pass when the first close did not finish, a ready-to-merge one included', async () => {
    const host = await endedEpic('skipped');
    jest.spyOn(app.app.get(SubtaskPort), 'skipping').mockImplementationOnce(() => {
      throw new Error('no skip');
    });

    await pass();

    expect(host.closed).toEqual([2]);
    await pass();
    expect([storedState(await child(app, 'a')).outcome, host.closed]).toEqual(['skipped', [2, 1]]);
  });

  it('returns while a part whose drive has not left is ended in the background, and ends it once the drive has left', async () => {
    const host = await endedEpic('skipped');
    const ops = app.app.get(SubtaskOps);
    const closeSkipped = ops.closeSkipped.bind(ops);
    let leave!: () => void;
    const left = new Promise<void>((resolve) => {
      leave = resolve;
    });
    jest.spyOn(ops, 'closeSkipped').mockImplementation(async (parent, run, reason) => {
      if (run.key === `${KEY}-a`) await left;
      return closeSkipped(parent, run, reason);
    });
    const sweep = leftovers((key) => key === `${KEY}-a`);

    await sweep.run();

    expect(host.closed).toEqual([2]);
    leave();
    await sweep.close();
    expect([storedState(await child(app, 'a')).outcome, host.closed]).toEqual(['skipped', [2, 1]]);
  });

  it('says the epic was closed when it ended without a merge', async () => {
    await endedEpic(CLOSED);

    await pass();

    expect(storedState(await child(app, 'b')).reason?.message).toBe('the epic was closed');
  });

  it('leaves the tasks of a done run whose plan did not split', async () => {
    const host = await endedEpic(MERGED);
    const runs = app.app.get(RunRepository);
    await runs.change(KEY, (parent) => {
      parent.epicAt = null;
    });

    await pass();

    expect(host.closed).toEqual([]);
    expect(storedState(await child(app, 'a')).outcome).not.toBe('skipped');
  });

  it('changes nothing on a second pass', async () => {
    const host = await endedEpic(MERGED);
    await pass();
    const before = [await child(app, 'a'), await child(app, 'b')].map((run) => run.revision);

    await pass();

    expect([await child(app, 'a'), await child(app, 'b')].map((run) => run.revision)).toEqual(before);
    expect(host.closed).toEqual([1, 2]);
  });

  it('reads an epic that has a subtask to close, and no longer once every subtask is closed and freed', async () => {
    await endedEpic(MERGED);
    const runs = app.app.get(RunRepository);
    const readKeys = watchRunReads(runs);

    await pass();

    const first = await readKeys();
    for (const key of [KEY, `${KEY}-a`, `${KEY}-b`]) expect(first).toContain(key);

    // Retention frees the workspace of the merged subtask, as it does on its next pass.
    await runs.markWorkspaceRemoved(`${KEY}-c`);
    jest.restoreAllMocks();
    const second = watchRunReads(runs);
    await pass();
    await pass();

    expect((await second()).filter((key) => key.startsWith(KEY))).toEqual([]);
  });
});
