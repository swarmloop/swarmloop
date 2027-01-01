import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { RunCommandsService } from '../../api/run-commands/run-commands.service';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { runBusy } from '../../history/commands/run-busy';
import { ARTIFACTS } from '../contract/artifacts';
import { DocumentEntity, RunEntity, StepStatEntity } from '../../history/entities';
import { DocumentRepository } from '../../history/documents/document.repository';
import { handBackStart } from '../../history/backlog/task-rows';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { REASON } from '../../contract/reasons/reason-words';
import { CommandService } from '../../pipeline/commands/command.service';
import { PERSON_RESUME } from '../../pipeline/commands/resume-sender';
import { PlaceKeeper } from '../../pipeline/places/place-keeper';
import { Reconciler } from '../../pipeline/reconciler/reconciler';
import type { TestApp } from '../../testing/test-app';
import { NO_CI_NOTE } from './split/pass';
import { VisitRepository } from '../../history/visits/visit.repository';
import { repositoryVisit } from '../../history/repository.spec-helpers';
import { git } from '../../testing/runs.spec-helpers';
import { SubtaskOps } from '../shared/subtasks/subtask-ops';
import { EpicPlaces } from '../shared/epics/epic-places';
import { handoffText } from '../shared/visits/handoff';
import {
  FakeHost,
  FEATURE,
  KEY,
  child,
  mergeWorld,
  opened,
  finish,
  parentState,
  pass,
  seedMergeParent,
  seedParent,
  setStatus,
  settle,
  statuses,
  task,
  tasksOf,
  work,
  world,
} from './split-implement.spec-helpers';

/** The run of a task is done and its merge is recorded, as a pass that merged it leaves it. */
async function recordMerge(app: TestApp, id: string): Promise<void> {
  const run = await child(app, id);
  writeRunState(run, {
    status: 'done',
    currentStep: 'done',
    merge: { merged: { demo: { sha: 'abc', by: null, at: '2026-11-19T00:07:10.000Z', url: null } } },
  });
  await storeRun(app.app.get(RunRepository), run);
}

/** The pipeline visit of a subtask that ended for no CI: it says so by its code. */
async function noCiVisit(app: TestApp, id: string, status: string): Promise<void> {
  const visit = { ...repositoryVisit(), step: 'pipeline', status, code: 'NO_CI', document: null };
  await app.app.get(VisitRepository).finishVisit(await child(app, id), visit);
}

describe('split implement', () => {
  let app: TestApp;

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  it('makes a run for every task at once, starts those with no dependency, and holds no claim between passes', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a']), task('c')]);

    await pass(app);

    const runs = app.app.get(RunRepository);
    const parent = (await runs.findRun(KEY))!;
    expect((await runs.childLines(parent)).map((run) => run.key)).toEqual([`${KEY}-a`, `${KEY}-b`, `${KEY}-c`]);
    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-c`]);
    expect(existsSync(join(app.root, 'worktrees', `${KEY}-b`))).toBe(false);
    expect(await statuses(app)).toEqual({ a: 'running', b: 'waiting', c: 'running' });
    expect((await tasksOf(app))[1]?.note).toBe('waiting for a');
    expect(storedState(await child(app, 'b')).reason).toMatchObject({
      code: ERROR_CODES.SUBTASK_WAITING,
      message: 'waiting for a',
    });
    expect(parent).toMatchObject({ status: 'waiting', ownerPid: null, activeAttempt: null });
    expect(runs.held(parent)).toBe(false);
    expect((await parentState(app)).reason).toMatchObject({ code: ERROR_CODES.SUBTASKS_RUNNING });
  });

  it('the split pass claims its implement with runner split', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);

    await pass(app);

    expect((await app.app.get(RunRepository).findRun(KEY))?.runner).toBe('split');
  });

  it('names each waiting subtask and what it waits on in the reason of the parent and in its note', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    const waiting = await child(app, 'a');
    writeRunState(waiting, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SUBTASK_WAITING, message: 'waiting for b: withHostRetries' },
    });
    await storeRun(app.app.get(RunRepository), waiting);

    await pass(app);

    expect((await tasksOf(app))[0]?.note).toBe('a waits for b: withHostRetries');
    expect((await parentState(app)).reason?.message).toContain('a waits for b: withHostRetries');
  });

  it('starts as many ready parts as the keeper grants', async () => {
    const built = await world({ RUNS_PARALLEL: '3' });
    app = built.app;
    await seedParent(app, [task('a'), task('b'), task('c'), task('d')]);

    await pass(app);
    expect(built.launched).toHaveLength(3);
    expect(await statuses(app)).toEqual({ a: 'running', b: 'running', c: 'running', d: 'waiting' });
    expect((await tasksOf(app))[3]?.note).toBe('waits for a free place: 3 of RUNS_PARALLEL');

    await setStatus(app, 'a', 'merged');
    await finish(app, 'a');
    await settle(app);
    await pass(app);
    expect(built.launched).toHaveLength(4);
    expect(await statuses(app)).toMatchObject({ a: 'merged', d: 'running' });
  });

  it('starts its first part with RUNS_PARALLEL 1 when nothing else works, its own pass not counted', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);

    await pass(app);

    expect(built.launched).toEqual([`${KEY}-a`]);
    expect((await tasksOf(app))[1]?.note).toBe('waits for a free place: 1 of RUNS_PARALLEL');
  });

  it('stores a part as queued before its start is sent', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);

    await pass(app);

    expect(built.startCodes[`${KEY}-a`]).toBe(REASON.queued);
  });

  it('sends a part again that went back before its first claim, where a pass that finds nothing new would not', async () => {
    const built = await world({ RUNS_PARALLEL: '2' });
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await settle(app);
    const runs = app.app.get(RunRepository);
    const quiet = await pass(app);
    expect(quiet.message).toBe(`${KEY} has nothing new`);

    // The fake start left a visit on the run; a start that ended before its claim leaves none.
    await app.app
      .get(DataSource)
      .getRepository(StepStatEntity)
      .delete({ runId: (await child(app, 'a')).id });
    await handBackStart(
      (key, apply) => runs.change(key, apply),
      (_key, change) => change(),
      `${KEY}-a`,
    );
    const result = await pass(app);

    expect(result.message).not.toBe(`${KEY} has nothing new`);
    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-a`]);
  });

  it('sends a part that went back only when the keeper grants it a place, never past the limit', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await settle(app);
    const runs = app.app.get(RunRepository);
    await app.app
      .get(DataSource)
      .getRepository(StepStatEntity)
      .delete({ runId: (await child(app, 'a')).id });
    await handBackStart(
      (key, apply) => runs.change(key, apply),
      (_key, change) => change(),
      `${KEY}-a`,
    );
    await runs.begin('other', 'implement');
    expect((await runs.heldPlaces()).length).toBe(1);

    await pass(app);

    expect(built.launched).toEqual([`${KEY}-a`]);
    expect((await runs.heldPlaces()).length).toBe(1);
    expect((await tasksOf(app))[0]?.note).toBe('waits for a free place: 1 of RUNS_PARALLEL');

    await app.app.get(DataSource).getRepository(RunEntity).update({ key: 'other' }, { state: 'done' });
    await app.app.get(PlaceKeeper).handOut(new Set(['other']));
    await settle(app);
    await app.settled();

    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-a`]);
    expect((await runs.heldPlaces()).length).toBe(1);
  });

  it('is quiet and writes nothing with no kept or free place', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    await settle(app);
    const documents = app.app.get(DocumentRepository);
    const body = await documents.latestBody(KEY, 'subtasks');
    const state = await parentState(app);

    const result = await pass(app);

    expect(result.message).toBe(`${KEY} has nothing new`);
    expect(built.launched).toEqual([`${KEY}-a`]);
    expect(await documents.latestBody(KEY, 'subtasks')).toBe(body);
    expect(await parentState(app)).toEqual(state);
  });

  it('is not quiet for an epic whose ready parts are outside the line, and puts them in it', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    await settle(app);
    const places = app.app.get(EpicPlaces);
    const parent = (await app.app.get(RunRepository).findRun(KEY))!;
    expect(places.standing(parent)).toBe(true);
    // A restart leaves the keeper's line empty while the parts still hold every place.
    await places.take(parent, []);
    expect(places.available(parent)).toBe(0);
    expect(places.standing(parent)).toBe(false);

    const result = await pass(app);

    expect(result.message).not.toBe(`${KEY} has nothing new`);
    expect(places.standing(parent)).toBe(true);
  });

  it('hands the place of a part that went to CI to the next ready part without a timer tick', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    expect(built.launched).toEqual([`${KEY}-a`]);

    await app.app
      .get(RunRepository)
      .change(`${KEY}-a`, (run) =>
        writeRunState(run, { status: 'running', currentStep: 'pipeline', ownerPid: process.pid }),
      );
    await settle(app);

    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-b`]);
  });

  it('starts a task only when its dependencies are merged or skipped', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a']), task('c', ['b'])]);

    await pass(app);
    expect(built.launched).toEqual([`${KEY}-a`]);

    await finish(app, 'a');
    await pass(app);
    expect(await statuses(app)).toEqual({ a: 'green', b: 'waiting', c: 'waiting' });
    expect(built.launched).toEqual([`${KEY}-a`]);

    await setStatus(app, 'a', 'merged');
    await pass(app);
    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-b`]);
    expect(await statuses(app)).toEqual({ a: 'merged', b: 'running', c: 'waiting' });
  });

  it('changes nothing when a pass runs twice in a row', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    const documents = app.app.get<Repository<DocumentEntity>>(getRepositoryToken(DocumentEntity));
    const stored = () => documents.count({ where: { kind: 'subtasks' } });

    await pass(app);
    const body = await app.app.get(DocumentRepository).latestBody(KEY, 'subtasks');
    const count = await stored();
    const children = (await app.app.get(RunRepository).listRuns()).length;

    await pass(app);

    expect(await app.app.get(DocumentRepository).latestBody(KEY, 'subtasks')).toBe(body);
    expect(await stored()).toBe(count);
    expect((await app.app.get(RunRepository).listRuns()).length).toBe(children);
    expect(built.launched).toEqual([`${KEY}-a`]);
  });

  it('starts a pass through the command door when a subtask run ends', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    await pass(app);

    // The subtask run goes through its steps and ends done; the parent hears of it and runs a pass.
    await app.pipeline.runThrough(`${KEY}-a`);
    await settle(app);

    expect(await statuses(app)).toEqual({ a: 'green', b: 'waiting' });
    expect((await parentState(app)).state).toBe('waiting');
  });

  it('records no CI on the feature branch for a green subtask whose merge request had no pipeline', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await finish(app, 'a');
    await noCiVisit(app, 'a', 'done');

    await pass(app);

    expect((await tasksOf(app))[0]).toMatchObject({ status: 'green', note: NO_CI_NOTE });
  });

  it('records no CI on the feature branch for a green subtask whose pipeline step ended skipped for no CI', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await finish(app, 'a');
    await noCiVisit(app, 'a', 'skipped');

    await pass(app);

    expect((await tasksOf(app))[0]).toMatchObject({ status: 'green', note: NO_CI_NOTE });
  });

  it('marks a task skipped with the note when its run ended with the behavior already delivered, and its dependent starts', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    await pass(app);
    await finish(app, 'a');
    await app.app.get(DocumentRepository).putDocument(await child(app, 'a'), 'commit', 'already delivered: src/a.ts\n');

    await pass(app);

    expect(await tasksOf(app)).toMatchObject([
      { id: 'a', status: 'skipped', note: 'already delivered: src/a.ts' },
      { id: 'b', status: 'running' },
    ]);
  });

  it('blocks the parent naming the failed subtask, and Skip task goes on', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    await pass(app);
    const failed = await child(app, 'a');
    writeRunState(failed, { status: 'failed', reason: { code: 'BLOCKED', message: 'review kept returning' } });
    await storeRun(app.app.get(RunRepository), failed);

    await pass(app);

    const blocked = await parentState(app);
    expect(blocked.state).toBe('waiting');
    expect(blocked.reason).toMatchObject({ code: ERROR_CODES.SUBTASK_BLOCKED, on: 'run' });
    expect(blocked.reason?.message).toContain('subtask a');

    await app.app.get(CommandService).submit('skip', KEY, { taskId: 'a' });
    await settle(app);

    expect(await statuses(app)).toEqual({ a: 'skipped', b: 'running' });
    expect(built.launched).toContain(`${KEY}-b`);
    expect((await parentState(app)).state).toBe('waiting');
  });

  it('stops every subtask and starts none when the parent is stopped, and Resume goes on', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b'), task('c', ['a'])]);
    await pass(app);
    await work(app, 'a');
    await work(app, 'b');

    await app.app.get(CommandService).submit('stop', KEY, {});

    expect((await parentState(app)).state).toBe('stopped');
    expect(storedState(await child(app, 'a')).state).toBe('stopped');
    expect(storedState(await child(app, 'b')).state).toBe('stopped');
    await app.app.get(Reconciler).resumeSubtaskParents();
    await settle(app);
    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-b`]);
    expect((await parentState(app)).state).toBe('stopped');

    await app.app.get(CommandService).submit('resume', KEY, { ...PERSON_RESUME });
    await settle(app);

    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-b`, `${KEY}-a`, `${KEY}-b`]);
    expect(await statuses(app)).toEqual({ a: 'running', b: 'running', c: 'waiting' });
    expect((await parentState(app)).state).toBe('waiting');
  });

  it('goes on after a restart', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    await pass(app);
    await finish(app, 'a');

    app = await app.restart();
    await settle(app);

    expect(await statuses(app)).toEqual({ a: 'green', b: 'waiting' });
  });

  it('launches the new run of a running task whose run was removed, and keeps the task running', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await app.app.get(RunCommandsService).remove(`${KEY}-a`);

    await pass(app);

    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-a`]);
    expect(await statuses(app)).toEqual({ a: 'running' });

    await pass(app);

    expect(built.launched).toEqual([`${KEY}-a`, `${KEY}-a`]);
  });

  it('is started by the reconciler timer for a parent that waits', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    await finish(app, 'a');

    await app.app.get(Reconciler).resumeSubtaskParents();
    await settle(app);

    expect(await statuses(app)).toEqual({ a: 'green' });
  });

  it('removes the subtasks of a Replay at plan, and keeps them for a Replay at a later step', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    jest.spyOn(app.pipeline, 'replay').mockImplementation(async (_key, _name, _prompt, _start, before) => {
      await before?.(() => false);
      return { kind: 'started' };
    });
    const runs = app.app.get(RunRepository);
    const commands = app.app.get(CommandService);

    await commands.submit('replay', KEY, { step: 'checks', prompt: 'again' });
    expect(await runs.childLines((await runs.findRun(KEY))!)).toHaveLength(2);

    // A replay at plan keeps the runs of the tasks that have started, as the plan keeps those tasks.
    await setStatus(app, 'a', 'waiting');
    await setStatus(app, 'b', 'waiting');
    await commands.submit('replay', KEY, { step: 'plan', prompt: 'again' });
    expect(await runs.childLines((await runs.findRun(KEY))!)).toEqual([]);
    expect((await runs.listRuns()).map((run) => run.key)).toEqual([KEY]);
  });

  it('leaves no subtask, row or worktree, behind when the parent is removed', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b')]);
    await pass(app);
    mkdirSync(join(app.root, 'worktrees', `${KEY}-a`, 'demo'), { recursive: true });

    await app.app.get(RunCommandsService).remove(KEY);

    expect(await app.app.get(RunRepository).listRuns()).toEqual([]);
    expect(existsSync(join(app.root, 'worktrees', `${KEY}-a`))).toBe(false);
  });

  it('moves the parent to checks, skipping implement-improve, when every task is merged or skipped', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a'), task('b', ['a'])]);
    await pass(app);
    await setStatus(app, 'a', 'merged');
    await setStatus(app, 'b', 'skipped');

    await pass(app);

    const parent = (await app.app.get(RunRepository).findRun(KEY))!;
    expect(parent).toMatchObject({ currentStep: 'checks', status: 'waiting' });
    expect(await app.app.get(DocumentRepository).latestBody(KEY, 'implementation')).toContain('Task a (merged)');
    expect(await app.app.get(DocumentRepository).latestBody(KEY, 'implementation_result')).toContain('Task a (merged)');
  });

  it('takes a task merged by an earlier pass as merged and moves the parent on', async () => {
    const built = await world();
    app = built.app;
    const parent = await seedParent(app, [task('a'), task('b', ['a'])]);
    await app.app.get(DocumentRepository).putDocument(parent, 'repos', 'demo\n');
    await pass(app);
    await setStatus(app, 'a', 'merged');
    await setStatus(app, 'b', 'green');
    await recordMerge(app, 'b');

    await pass(app);

    expect(await statuses(app)).toEqual({ a: 'merged', b: 'merged' });
    expect((await tasksOf(app))[1]?.merged).toEqual({ demo: 'abc' });
    expect(await app.app.get(RunRepository).findRun(KEY)).toMatchObject({ currentStep: 'checks', status: 'waiting' });
  });

  it('waits on a held part as running, keeps its start, and sends it again once the door takes it', async () => {
    const built = await world({ RUNS_PARALLEL: '1' });
    app = built.app;
    const parent = await seedParent(app, [task('a')]);
    await pass(app);
    const part = await child(app, 'a');
    const start = { type: 'resume', key: 'subtask-needs-a-1', by: 'machine', level: null } as const;
    await app.app
      .get(DocumentRepository)
      .putDocument(part, ARTIFACTS.partStart.kind, ARTIFACTS.partStart.format(start));
    const accept = jest.spyOn(app.app.get(CommandService), 'accept');
    accept.mockRejectedValueOnce(runBusy(part.key, part));

    await pass(app);

    expect(await statuses(app)).toEqual({ a: 'running' });
    expect((await parentState(app)).reason).toMatchObject({ code: ERROR_CODES.SUBTASKS_RUNNING });
    expect(await app.app.get(DocumentRepository).latestBody(part.key, ARTIFACTS.partStart.kind)).toBe(
      ARTIFACTS.partStart.format(start),
    );
    expect(storedState(await child(app, 'a')).reason?.code).toBe(REASON.queued);

    // The one place is the part's own: a start that goes on does not ask the keeper for another.
    await pass(app);

    expect(accept).toHaveBeenLastCalledWith('resume', part.key, expect.anything(), { idempotencyKey: start.key });
    expect(await app.app.get(DocumentRepository).latestBody(part.key, ARTIFACTS.partStart.kind)).toBe('');
    expect(await app.app.get(RunRepository).findRun(parent.key)).toMatchObject({ status: 'waiting' });
  });

  it('reads a task whose move has not run as running, and merges nothing of it', async () => {
    const built = await world();
    app = built.app;
    const parent = await seedParent(app, [task('a')]);
    await app.app.get(DocumentRepository).putDocument(parent, 'repos', 'demo\n');
    await pass(app);
    await setStatus(app, 'a', 'green');
    await recordMerge(app, 'a');
    const move = jest.spyOn(app.app.get(SubtaskOps), 'moveOf').mockResolvedValue({ kind: 'moving' });

    await pass(app);

    expect(await statuses(app)).toEqual({ a: 'running' });
    expect((await app.app.get(RunRepository).findRun(KEY))?.currentStep).toBe('implement');

    move.mockResolvedValue(null);
    await pass(app);

    expect(await statuses(app)).toEqual({ a: 'merged' });
  });

  it('is not quiet and is started by the timer when its subtasks say green for a child whose merge is recorded', async () => {
    const built = await world();
    app = built.app;
    const seeded = await seedParent(app, [task('a'), task('b')]);
    await app.app.get(DocumentRepository).putDocument(seeded, 'repos', 'demo\n');
    await pass(app);
    await setStatus(app, 'a', 'merged');
    await setStatus(app, 'b', 'green');
    await recordMerge(app, 'b');
    const runs = app.app.get(RunRepository);
    const parent = (await runs.findRun(KEY))!;
    writeRunState(parent, {
      status: 'waiting',
      reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'running' },
    });
    await storeRun(runs, parent);
    await runs.recordSubtaskFingerprint(parent, await runs.subtaskFingerprint(parent));

    await app.app.get(Reconciler).resumeSubtaskParents();
    await settle(app);

    expect(await statuses(app)).toEqual({ a: 'merged', b: 'merged' });
    expect((await app.app.get(RunRepository).findRun(KEY))?.currentStep).not.toBe('implement');
  });

  it('leaves a settled parent with a rebase conflict to the agent path, not the passes', async () => {
    const built = await world();
    app = built.app;
    const parent = await seedParent(app, [task('a')]);
    await setStatus(app, 'a', 'merged');
    await app.app.get(DocumentRepository).putDocument(parent, 'rebase_conflict', 'pending\n');

    await pass(app);

    expect((await app.app.get(RunRepository).findRun(KEY))?.currentStep).not.toBe('checks');
  });

  it('keeps a parent stopped that a blocked subtask held', async () => {
    const built = await world();
    app = built.app;
    await seedParent(app, [task('a')]);
    await pass(app);
    const failed = await child(app, 'a');
    writeRunState(failed, { status: 'failed', reason: { code: 'BLOCKED', message: 'x' } });
    await storeRun(app.app.get(RunRepository), failed);
    await pass(app);
    expect((await parentState(app)).reason?.code).toBe(ERROR_CODES.SUBTASK_BLOCKED);

    await app.app.get(CommandService).submit('stop', KEY, {});
    await app.app.get(Reconciler).resumeSubtaskParents();
    await settle(app);

    expect((await parentState(app)).state).toBe('stopped');
  });
});

describe('split merge', () => {
  let app: TestApp;

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  it('merges the green tasks one at a time in task order, into the feature branch only, and moves the parent worktree', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b'), task('c', ['a'])]);
    await opened(app, built.host, 'b', { demo: 2 });
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    await finish(app, 'b');

    await pass(app);

    expect(built.host.merges).toEqual([1, 2]);
    expect(built.host.merges.map((iid) => built.host.targets.get(iid))).toEqual([FEATURE, FEATURE]);
    expect(await statuses(app)).toEqual({ a: 'merged', b: 'merged', c: 'running' });
    expect(built.launched).toContain(`${KEY}-c`);
    const tasks = await tasksOf(app);
    expect(tasks[0]?.merged).toEqual({ demo: built.host.merged.get(1) });
    expect(git(built.tree, ['rev-parse', 'HEAD'])).toBe(built.host.merged.get(2));
  });

  it('records the merge and names both heads when the parent worktree has commits the feature branch lacks', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    writeFileSync(join(built.tree, 'local.txt'), 'local\n');
    git(built.tree, ['add', '.']);
    git(built.tree, ['commit', '-m', 'local']);
    const local = git(built.tree, ['rev-parse', 'HEAD']);

    const result = await pass(app);

    expect(await statuses(app)).toEqual({ a: 'merged' });
    expect(built.host.merges).toEqual([1]);
    expect(result.message).toContain(local);
    expect(result.message).toContain(`${FEATURE} at ${built.host.merged.get(1)}`);
    expect(git(built.tree, ['rev-parse', 'HEAD'])).toBe(local);

    await pass(app);
    expect(built.host.merges).toEqual([1]);
  });

  it('deletes the branch of a merged subtask', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');

    await pass(app);

    expect(built.host.deleted).toEqual(['feature/PROJ-300-a-ship-the-field']);
  });

  it('sends a Rebase to a subtask whose merge conflicts, and merges it when it comes back green', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    built.host.conflicts.add(1);

    await pass(app);

    expect(built.rebased).toEqual([`${KEY}-a`]);
    expect(built.host.merges).toEqual([]);
    expect(await statuses(app)).toEqual({ a: 'running' });
    expect((await tasksOf(app))[0]?.note).toBe('rebased onto the epic: the feature branch moved on');
    const handoff = await app.app.get(DocumentRepository).latestBody(`${KEY}-a`, ARTIFACTS.handoff.kind);
    expect(handoffText(handoff)).toContain('rebased onto the epic: the feature branch moved on');

    built.host.conflicts.delete(1);
    await pass(app);

    expect(built.host.merges).toEqual([1]);
    expect(await statuses(app)).toEqual({ a: 'merged' });
  });

  it('sends a Rebase to an open subtask whose merge request conflicts after a merge', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await opened(app, built.host, 'b', { demo: 2 });
    await finish(app, 'a');
    const second = await child(app, 'b');
    writeRunState(second, { status: 'waiting', currentStep: 'code-review' });
    await storeRun(app.app.get(RunRepository), second);
    built.host.conflicts.add(2);

    await pass(app);

    expect(built.host.merges).toEqual([1]);
    expect(built.rebased).toEqual([`${KEY}-b`]);
  });

  it('merges a task over two repositories one after the other, and only the one left after a crash between them', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1, lib: 2 });
    await finish(app, 'a');
    built.host.crashOn = 2;

    await pass(app);

    expect(built.host.merges).toEqual([1]);

    built.host.crashOn = null;
    await pass(app);

    expect(built.host.merges).toEqual([1, 2]);
    expect(await statuses(app)).toEqual({ a: 'merged' });
    expect((await tasksOf(app))[0]?.merged).toEqual({
      demo: built.host.merged.get(1),
      lib: built.host.merged.get(2),
    });
  });

  it('does not merge twice when the host reports the request merged before it was recorded', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    built.host.merged.set(1, 'abc123');

    await pass(app);

    expect(built.host.merges).toEqual([]);
    expect(await statuses(app)).toEqual({ a: 'merged' });
    expect((await tasksOf(app))[0]?.merged).toEqual({ demo: 'abc123' });
  });

  it('blocks the parent with the message of a host that refuses a merge for another reason than a conflict', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    built.host.refusal = 'At least 1 approving review is required';

    await pass(app);

    const state = await parentState(app);
    expect(state.state).toBe('waiting');
    expect(state.reason).toMatchObject({ code: ERROR_CODES.SUBTASK_BLOCKED });
    expect(state.reason?.message).toContain('At least 1 approving review is required');
    expect(built.rebased).toEqual([]);
    expect(await statuses(app)).toEqual({ a: 'green' });
  });

  it('does not merge a green task whose head has a failing check, names it to the parent, and merges no later task', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await opened(app, built.host, 'b', { demo: 2 });
    await finish(app, 'a');
    await finish(app, 'b');
    built.host.failing.add(1);

    await pass(app);

    const state = await parentState(app);
    expect(state.state).toBe('waiting');
    expect(state.reason?.message).toContain('subtask a was not merged: checks failing: test');
    expect(built.host.merges).toEqual([]);
    expect(await statuses(app)).toEqual({ a: 'green', b: 'green' });
  });

  it('does not merge a green task whose request is a draft and waits for its next try', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    built.host.drafts.add(1);

    await pass(app);

    const state = await parentState(app);
    expect(state.state).toBe('waiting');
    expect(state.reason?.code).toBe(ERROR_CODES.HOST_UNAVAILABLE);
    expect(state.reason?.retryAt).toBeDefined();
    expect(state.reason?.message).toContain('subtask a was not merged: waits for its merge request to leave draft');
    expect(built.host.merges).toEqual([]);
  });

  it('merges a task with the head the gate read as the guard', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');

    await pass(app);

    expect(built.host.guards.get(1)).toBe(FakeHost.headOf(1));
  });

  it('stores the merged_files document of a task before its run records the merge', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await finish(app, 'a');
    const ops = app.app.get(SubtaskOps);
    const record = ops.recordMerged.bind(ops);
    const stored: Array<string | null> = [];
    jest.spyOn(ops, 'recordMerged').mockImplementation(async (parent, run, merged) => {
      stored.push(await app.app.get(DocumentRepository).latestBody(run.key, 'merged_files'));
      return record(parent, run, merged);
    });

    await pass(app);

    expect(stored).toEqual(['']);
  });

  it('lands a green task behind the new tip as it is, and rebases only the one the host reads as conflicting', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b'), task('c')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await opened(app, built.host, 'b', { demo: 2 });
    await opened(app, built.host, 'c', { demo: 3 });
    for (const id of ['a', 'b', 'c']) await finish(app, id);
    built.host.conflicts.add(3);

    await pass(app);

    expect(built.host.merges).toEqual([1, 2]);
    // Each merge moves the tip, so the conflicting task is moved onto each new tip; no other task is moved.
    expect(new Set(built.rebased)).toEqual(new Set([`${KEY}-c`]));
    expect(await statuses(app)).toEqual({ a: 'merged', b: 'merged', c: 'running' });
    expect((await tasksOf(app))[2]?.note).toBe('rebased onto the epic after b merged');
  });

  it('closes the merge requests of the subtasks on a Replay at plan', async () => {
    const built = await mergeWorld();
    app = built.app;
    await seedMergeParent(app, [task('a'), task('b')]);
    await opened(app, built.host, 'a', { demo: 1 });
    await opened(app, built.host, 'b', { demo: 2 });
    jest.spyOn(app.pipeline, 'replay').mockImplementation(async (_key, _name, _prompt, _start, before) => {
      await before?.(() => false);
      return { kind: 'started' };
    });
    // A replay at plan keeps the runs of the tasks that have started, as the plan keeps those tasks.
    await setStatus(app, 'a', 'waiting');
    await setStatus(app, 'b', 'waiting');

    await app.app.get(CommandService).submit('replay', KEY, { step: 'plan', prompt: 'again' });

    expect([...built.host.closed].sort((a, b) => a - b)).toEqual([1, 2]);
  });
});
