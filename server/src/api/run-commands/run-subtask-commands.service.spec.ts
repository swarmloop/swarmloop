import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { refusedAsBusy } from '../../history/commands/run-busy';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { save } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import { RunSubtaskCommandsService } from './run-subtask-commands.service';
import type { Subtask } from '../../contract/steps/subtask';
import { NEEDS_ANSWERS } from '../../contract/states/run-state';
import { writeRunState } from '../../history/run-state';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import type { Interrupted } from '../../pipeline/lifecycle/interrupt/running';
import { CommandRepository } from '../../history/commands/command.repository';
import { parseSubtasks, SUBTASKS_KIND } from '../../contract/steps/subtask';
import { storedState } from '../../history/run-state';
import { renderQuestions } from '../../steps/research/record';
import { questionFor } from '../../steps/implement/split/questions';

describe('a part of a slug run', () => {
  const task: Subtask = {
    id: 'main-move-and-stored-block',
    title: 'Move the block',
    description: 'Move it.',
    depends: [],
    files: ['src/a.ts'],
    proof: 'a test',
    status: 'pending',
  };

  it('opens and launches under a key longer than a run id may be', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-key-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const parent = await save(runs, 'epic-conflict-implement-mwu2hcx3', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      parent.projects = 'demo\n';
      await storeRun(runs, parent);
      const documents = app.get(DocumentRepository);
      await documents.putDocument(parent, 'requirements', `${JSON.stringify({ prompt: 'Move it\n', tickets: [] })}\n`);
      await documents.putDocument(parent, 'contract', '- decided: keep it\n');
      const commands = app.get(RunSubtaskCommandsService);

      const run = await commands.openSubtask(parent, task);
      await commands.launchSubtask(parent, task);

      const key = 'epic-conflict-implement-mwu2hcx3-main-move-and-stored-block';
      expect(run).toMatchObject({ key, parentRunId: parent.id, taskId: task.id });
      expect(pipeline.startDetached.mock.calls.map((call) => call[0] as string)).toEqual([key]);
    } finally {
      await app.close();
    }
  });

  it('writes the dependency rows of a subtask to the runs of its depends when it launches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-depends-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const parent = await save(runs, 'epic-depends', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      parent.projects = 'demo\n';
      await storeRun(runs, parent);
      await app
        .get(DocumentRepository)
        .putDocument(parent, 'requirements', `${JSON.stringify({ prompt: 'Move it\n', tickets: [] })}\n`);
      const commands = app.get(RunSubtaskCommandsService);
      const first = { ...task, id: 'first' };
      const second = { ...task, id: 'second' };
      const third = { ...task, id: 'third', depends: ['first', 'second', 'unknown'] };
      const [one, two, three] = [
        await commands.openSubtask(parent, first),
        await commands.openSubtask(parent, second),
        await commands.openSubtask(parent, third),
      ];

      await commands.launchSubtask(parent, first);
      await commands.launchSubtask(parent, third);

      const dependencies = app.get(RunDependencyRepository);
      expect((await dependencies.linksOf(one.id)).dependsOn).toEqual([]);
      expect((await dependencies.linksOf(two.id)).dependsOn).toEqual([]);
      expect((await dependencies.linksOf(three.id)).dependsOn).toEqual([one.id, two.id]);

      // A started subtask is not launched again: its rows are not written a second time.
      await dependencies.replace(three.id, []);
      const stored = await runs.findRun(three.key);
      writeRunState(stored as RunEntity, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, stored as RunEntity);
      await commands.launchSubtask(parent, third);
      expect((await dependencies.linksOf(three.id)).dependsOn).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('resumes an epic that waits on questions when the skip closes the question of the part', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-skip-'));
    const app = await bootSkipping(root, async () => left);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await save(runs, 'epic-skip-asks', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      parent.projects = 'demo\n';
      writeRunState(parent, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: NEEDS_ANSWERS, message: 'questions are open' },
      });
      await storeRun(runs, parent);
      await documents.putDocument(parent, 'requirements', `${JSON.stringify({ prompt: 'Move it\n', tickets: [] })}\n`);
      await documents.putDocument(parent, 'subtasks', `${JSON.stringify([task])}\n`);
      await documents.putDocument(
        parent,
        'subtask_questions',
        renderQuestions([questionFor(task.id, 'Which one?', '2026-01-01T00:00:00.000Z')]),
      );
      const port = app.get(SubtaskPort);
      const resumed = jest.spyOn(port, 'resumeParent').mockResolvedValue();
      const commands = app.get(RunSubtaskCommandsService);
      await commands.openSubtask(parent, task);

      await commands.skipTask(parent.key, task.id, 'cmd-1');

      expect(resumed.mock.calls.map((call) => [call[0].key, call[1]])).toEqual([[parent.key, 'skip-cmd-1']]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['a start refused as already running', { code: ERROR_CODES.RUN_BUSY }, true],
    ['a start refused for another reason, even with the same words', {}, false],
  ])('launches a task: %s', async (_name, refusal, busy) => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-busy-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'refused', message: 'part is already running', ...refusal }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const parent = await save(runs, 'epic-launch-busy', 'implement', 'waiting');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      parent.projects = 'demo\n';
      await storeRun(runs, parent);
      await app
        .get(DocumentRepository)
        .putDocument(parent, 'requirements', `${JSON.stringify({ prompt: 'Move it\n', tickets: [] })}\n`);
      const commands = app.get(RunSubtaskCommandsService);
      await commands.openSubtask(parent, task);

      const refused = await commands.launchSubtask(parent, task).catch((error: unknown) => error);

      expect(refusedAsBusy(refused)).toBe(busy);
      expect(refused).toBeInstanceOf(Error);
    } finally {
      await app.close();
    }
  });

  /**
   * Boots the app with a pipeline whose interrupt is `interrupt`, and skips a part the way the registration of
   * command-handlers does: the interrupt, then the supersede of the run's accepted commands.
   */
  async function bootSkipping(root: string, interrupt: (key: string) => Promise<Interrupted>) {
    const pipeline = { startDetached: jest.fn(), interrupt: jest.fn(interrupt) };
    const app = await seededBoot(root, pipeline);
    const commands = app.get(CommandRepository);
    jest.spyOn(app.get(SubtaskPort), 'skipping').mockReturnValue({
      interrupt,
      supersede: (runId) => commands.supersede(runId),
    });
    return app;
  }

  /** A parent run with one part of `task` opened, which holds the part's run waiting. */
  async function epicWithPart(app: Awaited<ReturnType<typeof seededBoot>>, key: string) {
    const runs = app.get(RunRepository);
    const documents = app.get(DocumentRepository);
    const parent = await save(runs, key, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    await storeRun(runs, parent);
    await documents.putDocument(parent, 'requirements', `${JSON.stringify({ prompt: 'Move it\n', tickets: [] })}\n`);
    await documents.putDocument(parent, 'subtasks', `${JSON.stringify([task])}\n`);
    const child = await app.get(RunSubtaskCommandsService).openSubtask(parent, task);
    jest.spyOn(app.get(SubtaskPort), 'resumeParent').mockResolvedValue();
    return { parent, child, runs, documents, commands: app.get(RunSubtaskCommandsService) };
  }

  /** The statuses of the tasks in the parent's subtasks document. */
  async function taskStatuses(documents: DocumentRepository, parent: RunEntity): Promise<string[]> {
    return parseSubtasks(await documents.latestBody(parent.key, SUBTASKS_KIND)).map((item) => item.status);
  }

  const left: Interrupted = { kind: 'left', hold: { stopped: () => false, release: () => undefined } };

  it('leaves the run and the task as they are until the step has left, then skips the run and supersedes its command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-wait-'));
    let leave: () => void = () => undefined;
    const drive = new Promise<void>((resolve) => (leave = resolve));
    let reached: () => void = () => undefined;
    const interrupting = new Promise<void>((resolve) => (reached = resolve));
    const app = await bootSkipping(root, async () => {
      reached();
      await drive;
      return left;
    });
    try {
      const { parent, child, runs, documents, commands } = await epicWithPart(app, 'epic-skip-wait');
      const queued = await app
        .get(CommandRepository)
        .accept({ type: 'rebase', key: child.key, payload: {}, admit: () => undefined });

      const before = await taskStatuses(documents, parent);
      const skipping = commands.skipTask(parent.key, task.id, 'cmd-1');
      await interrupting;
      expect(storedState((await runs.findRun(child.key)) as RunEntity).state).toBe('waiting');
      expect(await taskStatuses(documents, parent)).toEqual(before);

      leave();
      await skipping;
      const ended = (await runs.findRun(child.key)) as RunEntity;
      expect(storedState(ended)).toMatchObject({ state: 'done', outcome: 'skipped' });
      const stored = await app.get(CommandRepository).find(queued.command.id);
      expect(stored?.state).toBe('superseded');
      expect(await taskStatuses(documents, parent)).toEqual(['skipped']);
    } finally {
      await app.close();
    }
  });

  it('refuses a skip that a Stop overtook in plain words, and skips nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-part-overtaken-'));
    const app = await bootSkipping(root, async () => ({ kind: 'stopped' }));
    try {
      const { parent, child, runs, documents, commands } = await epicWithPart(app, 'epic-skip-overtaken');

      const before = await taskStatuses(documents, parent);
      const refused = commands.skipTask(parent.key, task.id, 'cmd-1');
      await expect(refused).rejects.toThrow(ConflictException);
      await expect(refused).rejects.toThrow(
        'The task was stopped while it was being skipped, so it is not skipped. Skip it again.',
      );
      expect(storedState((await runs.findRun(child.key)) as RunEntity).state).toBe('waiting');
      expect(await taskStatuses(documents, parent)).toEqual(before);
    } finally {
      await app.close();
    }
  });
});
