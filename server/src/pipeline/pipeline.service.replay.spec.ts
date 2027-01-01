import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { storeRun } from '../testing/store-run.spec-helpers';
import { AppConfig } from '../config/env/env';
import { RunRepository } from '../history/runs/run.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { writeRunState } from '../history/run-state';
import { SandboxService } from '../sandbox/sandbox.service';
import { CodeReviewStep } from '../steps/code-review/code-review.step';
import { PlanStep } from '../steps/plan/plan.step';
import { withPlan } from '../steps/plan/record';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { RunHosts } from '../integrations/code-host/run-hosts';
import { FetchFailed } from '../core/errors/swarmloop-error';
import { ServerClosing } from '../core/errors/server-closing';
import { renderMergeRequest } from '../steps/merge-request/record';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { answered } from '../steps/shared/questions/answers';
import { questionFor } from '../steps/implement/split/questions';
import { CommandRepository } from '../history/commands/command.repository';
import { CommandService } from './commands/command.service';
import { PipelineService } from './pipeline.service';
import { boot, settle } from './pipeline.service.spec-helpers';

describe('pipeline service replays', () => {
  it('gives startDetached the starter of a replay, and none when nobody is named', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-start-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const seeded = await runs.begin('PROJ-67', 'prepare');
      seeded.status = 'waiting';
      seeded.currentStep = 'prepare';
      await storeRun(runs, seeded);
      const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
      await pipeline.replay('PROJ-67', 'prepare', 'Narrow the scope', { by: 'planner', level: 0 });
      expect(start.mock.calls[0]?.[1]).toMatchObject({ startBy: 'planner', level: 0 });
      await pipeline.replay('PROJ-67', 'prepare', 'Narrow the scope');
      expect(start.mock.calls[1]?.[1]).not.toHaveProperty('startBy');
    } finally {
      await app.close();
    }
  });

  it('keeps the checked pages of a run as they are through a Replay from plan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-pages-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.begin('PROJ-69', 'prepare');
      seeded.status = 'waiting';
      seeded.currentStep = 'implement';
      await storeRun(runs, seeded);
      await documents.putDocument(seeded, ARTIFACTS.checkPages.kind, '["overview"]\n');
      const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });

      await pipeline.replay('PROJ-69', 'plan', 'Keep the plan as it is.');

      expect(JSON.parse((await documents.latestBody('PROJ-69', ARTIFACTS.checkPages.kind)) ?? 'null')).toEqual([
        'overview',
      ]);
      expect((await runs.findRun('PROJ-69'))?.currentStep).toBe('plan');
      expect(start).toHaveBeenCalledWith('PROJ-69', expect.anything());
      await settle();
    } finally {
      await app.close();
    }
  });

  it('stores one instruction and closes the open question once for a Replay that runs twice with one command id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-twice-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.begin('PROJ-70', 'prepare');
      seeded.status = 'waiting';
      seeded.currentStep = 'research';
      await storeRun(runs, seeded);
      await documents.putDocument(seeded, 'questions', '- Which store?\n');
      jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });

      await pipeline.replay('PROJ-70', 'prepare', 'Narrow the scope', undefined, undefined, 'replay-1');
      const answersOnce = await documents.bodiesOfKind(seeded.id, 'answers');
      await expect(
        pipeline.replay('PROJ-70', 'prepare', 'Narrow the scope', undefined, undefined, 'replay-1'),
      ).resolves.toEqual({ kind: 'started' });

      expect(await documents.bodiesOfKind(seeded.id, 'instructions:prepare')).toEqual(['Narrow the scope']);
      const instructions = (await documents.listDocuments(seeded.id)).filter(
        (row) => row.kind === 'instructions:prepare',
      );
      expect(instructions.map((row) => row.path)).toEqual(['replay-1']);
      expect((await runs.findRun('PROJ-70'))?.prompt).toBe('Narrow the scope');
      expect(answersOnce.join('').split('started again from prepare')).toHaveLength(2);
      expect(await documents.bodiesOfKind(seeded.id, 'answers')).toEqual(answersOnce);
      await settle();
    } finally {
      await app.close();
    }
  });

  it('turns the merge requests of a done run back into drafts before a Replay starts its work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-draft-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.begin('PROJ-65', 'prepare');
      seeded.status = 'done';
      seeded.currentStep = 'done';
      await storeRun(runs, seeded);
      await documents.putDocument(
        seeded,
        'requirements',
        withPlan('{"prompt":"ship the field"}\n', { name: '', overview: '', items: ['add the field'], decision: null }),
      );
      const url = 'https://gitlab.example/group/demo/-/merge_requests/3';
      await documents.putDocument(
        seeded,
        'merge_request',
        renderMergeRequest([{ project: 'group/demo', iid: 3, url, draft: false, summary: 'Ships it.' }]),
      );
      const setDraft = jest.fn().mockResolvedValue(undefined);
      jest.spyOn(RunHosts.prototype, 'byName').mockReturnValue({ setDraft } as never);
      jest.spyOn(RunHosts.prototype, 'requiredCredentials').mockReturnValue({} as never);
      await pipeline.replay('PROJ-65', 'prepare', 'Narrow the scope');
      expect(setDraft).toHaveBeenCalledWith('group/demo', 3, true);
      const body = (await documents.latestBody('PROJ-65', 'merge_request')) ?? '';
      expect(body).toContain('draft: true');
      expect(body).toContain('Ships it.');
      await settle();
    } finally {
      await app.close();
    }
  });

  it('closes the open questions of a run a Replay starts again, its epic line and its planner escalation with it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-questions-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const chat = app.get(PlanChatStore);
      const parent = await runs.begin('PROJ-68', 'prepare');
      await runs.openSubtask('PROJ-68-b', parent.id, 'b', parent.startedBy, parent.agents);
      const part = await runs.change('PROJ-68-b', (row) => {
        row.currentStep = 'research';
        writeRunState(row, { status: 'waiting', reason: { code: 'NEEDS_ANSWERS', message: 'asks' } });
      });
      await documents.putDocument(part, 'requirements', '{"prompt":"ship the field"}\n');
      await documents.putDocument(part, 'questions', '- first?\n- second?\n');
      await documents.putDocument(part, 'answers', 'question: first?\nanswer: yes\n');
      const asked = questionFor('b', 'third?', '2026-01-01T00:00:00.000Z');
      await documents.putDocument(parent, 'subtask_questions', `- ${asked}\n`);
      await chat.appendEntry(part.key, {
        key: 'escalate-a',
        role: 'planner',
        kind: 'escalation',
        from: 'research',
        text: 'Which one?',
        at: '2026-01-01T00:00:00.000Z',
        state: 'pending',
      });
      jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });

      await pipeline.replay(part.key, 'plan', 'Start over');

      const answers = answered((await documents.latestBody(part.key, 'answers')) ?? '');
      expect(answers.get('first?')).toBe('yes');
      expect(answers.get('second?')).toBe('started again from plan');
      expect(await chat.pendingEscalations(part.key)).toEqual([]);
      expect(answered((await documents.latestBody(parent.key, 'answers')) ?? '').get(asked)).toBe(
        'started again from plan',
      );
      expect((await documents.latestBody(parent.key, 'subtask_questions')) ?? '').not.toContain(asked);
    } finally {
      await app.close();
    }
  });

  it('does not start a Replay when its merge request cannot be turned back into a draft', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-draft-fail-'));
    const app = await boot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.begin('PROJ-66', 'prepare');
      seeded.status = 'done';
      seeded.currentStep = 'done';
      await storeRun(runs, seeded);
      await documents.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
      const url = 'https://gitlab.example/group/demo/-/merge_requests/3';
      await documents.putDocument(
        seeded,
        'merge_request',
        renderMergeRequest([{ project: 'group/demo', iid: 3, url, draft: false, summary: '' }]),
      );
      const setDraft = jest.fn().mockRejectedValue(new FetchFailed('gitlab merge request failed'));
      jest.spyOn(RunHosts.prototype, 'byName').mockReturnValue({ setDraft } as never);
      jest.spyOn(RunHosts.prototype, 'requiredCredentials').mockReturnValue({} as never);
      await documents.putDocument(seeded, 'questions', '- which one?\n');
      await app.get(PlanChatStore).appendEntry('PROJ-66', {
        key: 'escalate-a',
        role: 'planner',
        kind: 'escalation',
        from: 'research',
        text: 'Which one?',
        at: '2026-01-01T00:00:00.000Z',
        state: 'pending',
      });
      const result = await app.get(PipelineService).replay('PROJ-66', 'prepare', 'Narrow the scope');
      expect(result).toEqual({ kind: 'refused', message: 'gitlab merge request failed' });
      expect((await runs.findRun('PROJ-66'))?.status).toBe('done');
      expect(await documents.latestBody('PROJ-66', 'answers')).toBeNull();
      expect(await app.get(PlanChatStore).pendingEscalations('PROJ-66')).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('a Replay of a step that leaves after 60 s changes nothing before the step leaves, and replays after', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-wait-'));
    const app = await boot(root);
    const runs = app.get(RunRepository);
    const pipeline = app.get(PipelineService);
    const held = await startHeldStep(app, root, 'PROJ-70');
    const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const before = jest.fn(async () => undefined);
      const replaying = pipeline.replay('PROJ-70', 'prepare', 'Narrow the scope', undefined, before);
      await advance(60_000);
      expect(before).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      expect((await runs.findRun('PROJ-70'))?.currentStep).toBe('code-review');
      held.finish();
      expect(await replaying).toEqual({ kind: 'started' });
      expect(before).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
      expect((await runs.findRun('PROJ-70'))?.currentStep).toBe('prepare');
    } finally {
      jest.useRealTimers();
      await settle();
      await app.close();
    }
  });

  it('a Replay waits while Docker is silent and goes on when Docker answers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-docker-'));
    const app = await boot(root);
    const pipeline = app.get(PipelineService);
    const held = await startHeldStep(app, root, 'PROJ-71');
    const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    const stopRun = jest.spyOn(app.get(SandboxService), 'stopRun').mockResolvedValue('unknown');
    const reconcileMs = app.get(AppConfig).env.RECONCILE_MS;
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const replaying = pipeline.replay('PROJ-71', 'prepare', 'Narrow the scope');
      await advance(3 * reconcileMs);
      expect(pipeline.leaving('PROJ-71')).toMatchObject({ command: 'replay', step: 'code-review' });
      expect(pipeline.leaving('PROJ-71')?.retryAt).toEqual(expect.any(String));
      expect(start).not.toHaveBeenCalled();
      stopRun.mockResolvedValue('gone');
      await advance(reconcileMs);
      expect(start).not.toHaveBeenCalled();
      held.finish();
      expect(await replaying).toEqual({ kind: 'started' });
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      await settle();
      await app.close();
    }
  });

  it('a Stop overtakes a Replay that waits for its step: the answer is stopped and nothing starts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-stop-'));
    const app = await boot(root);
    const pipeline = app.get(PipelineService);
    const held = await startHeldStep(app, root, 'PROJ-72');
    const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const replaying = pipeline.replay('PROJ-72', 'prepare', 'Narrow the scope');
      const stopping = pipeline.stop('PROJ-72', 'ana');
      expect(await replaying).toEqual({ kind: 'stopped' });
      expect(start).not.toHaveBeenCalled();
      held.finish();
      await advance(20_000);
      await stopping;
    } finally {
      jest.useRealTimers();
      await settle();
      await app.close();
    }
  });

  it('a Replay waits for a planner-message step of its run, which claims the run until it leaves', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-plan-'));
    const app = await boot(root);
    const pipeline = app.get(PipelineService);
    const runs = app.get(RunRepository);
    const seeded = await runs.begin('PROJ-73', 'plan');
    seeded.status = 'waiting';
    seeded.currentStep = 'plan';
    await storeRun(runs, seeded);
    const documents = app.get(DocumentRepository);
    await documents.putDocument(seeded, 'requirements', '{"prompt":"ship the field"}\n');
    await documents.putDocument(seeded, ARTIFACTS.repos.kind, 'demo\n');
    let finish: () => void = () => undefined;
    let executing!: () => void;
    const started = new Promise<void>((resolve) => {
      executing = resolve;
    });
    jest.spyOn(app.get(PlanStep), 'execute').mockImplementation(
      () =>
        new Promise((resolve) => {
          executing();
          finish = () => resolve({ exitCode: 0, message: 'planned' });
        }),
    );
    const planning = pipeline.step('plan', 'PROJ-73', { auto: true });
    expect(await Promise.race([started.then(() => 'executing'), planning])).toBe('executing');
    expect(await pipeline.startDetached('PROJ-73', {})).toMatchObject({ kind: 'refused' });
    const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const replaying = pipeline.replay('PROJ-73', 'prepare', 'Narrow the scope');
      await advance(60_000);
      expect(start).not.toHaveBeenCalled();
      finish();
      await planning;
      expect(await replaying).toEqual({ kind: 'started' });
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      await settle();
      await app.close();
    }
  });

  it('closing the module while a Replay waits on a drive ends the wait with ServerClosing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-close-'));
    const app = await boot(root);
    const pipeline = app.get(PipelineService);
    const held = await startHeldStep(app, root, 'PROJ-74');
    const start = jest.spyOn(pipeline, 'startDetached').mockResolvedValue({ kind: 'started' });
    const replaying = pipeline.replay('PROJ-74', 'prepare', 'Narrow the scope').then(
      () => null,
      (error: unknown) => error,
    );
    pipeline.onModuleDestroy();
    expect(await replaying).toBeInstanceOf(ServerClosing);
    expect(start).not.toHaveBeenCalled();
    held.finish();
    await settle();
    await app.close();
  });

  it('closing the module ends the caller of a submitted Replay with ServerClosing, and the command stays executing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-command-close-'));
    const app = await boot(root);
    const pipeline = app.get(PipelineService);
    const held = await startHeldStep(app, root, 'PROJ-76');
    const commands = app.get(CommandService);
    commands.register('replay', (key, payload) => pipeline.replay(key, 'prepare', String(payload.prompt)));
    const replay = pipeline.replay.bind(pipeline);
    let entered: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    jest.spyOn(pipeline, 'replay').mockImplementation((...args) => {
      entered();
      return replay(...args);
    });
    const submitted = commands.submit('replay', 'PROJ-76', { prompt: 'Narrow the scope' }).then(
      () => null,
      (error: unknown) => error,
    );
    await reached;

    pipeline.onModuleDestroy();

    expect(await submitted).toBeInstanceOf(ServerClosing);
    expect((await app.get(CommandRepository).listExecuting()).map((command) => command.type)).toEqual(['replay']);
    held.finish();
    await settle();
    await app.close();
  });
});

/** A code review that holds its drive until `finish` is called: the run is seeded in that step and its drive is started. */
async function startHeldStep(app: TestingModule, root: string, key: string): Promise<{ finish: () => void }> {
  let finish: () => void = () => undefined;
  let executing!: () => void;
  const started = new Promise<void>((resolve) => {
    executing = resolve;
  });
  jest.spyOn(app.get(CodeReviewStep), 'execute').mockImplementation(
    () =>
      new Promise((resolve) => {
        executing();
        finish = () => resolve({ exitCode: 0, message: 'done' });
      }),
  );
  const runs = app.get(RunRepository);
  const seeded = await runs.begin(key, 'code-review');
  writeRunState(seeded, { status: 'waiting' });
  await storeRun(runs, seeded);
  await app.get(PipelineService).startDetached(key, { path: root }, 'code-review');
  await started;
  return { finish: () => finish() };
}

/** Lets fake time run in steps, so each wait that starts on the way is armed. */
async function advance(ms: number): Promise<void> {
  for (let waited = 0; waited < ms; waited += 200) {
    await jest.advanceTimersByTimeAsync(200);
  }
}
