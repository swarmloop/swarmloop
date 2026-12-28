import { seedMigratedDatabase } from '../testing/migrated-database.spec-helpers';
import 'reflect-metadata';
import { storeRun } from '../testing/store-run.spec-helpers';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RunEntity } from '../history/runs/run.entity';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { SwarmloopConfigModule } from '../config/config.module';
import { writeEnvOverrides } from '../testing/env.spec-helpers';
import { AgentCallRepository } from '../history/agent-calls/agent-call.repository';
import { seedCall } from '../history/agent-calls/agent-call.spec-helpers';
import { parsePassFailure } from '../history/waits/pass-failure';
import { RunRepository } from '../history/runs/run.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { writeRunState } from '../history/run-state';
import { DocumentRepository } from '../history/documents/document.repository';
import { AGENT_RUNNER } from '../agent/run/runner';
import { SandboxService } from '../sandbox/sandbox.service';
import { CodeReviewStep } from '../steps/code-review/code-review.step';
import { PipelineStep } from '../steps/pipeline/pipeline.step';
import { withPlan } from '../steps/plan/record';
import { RunHosts } from '../integrations/code-host/run-hosts';
import { FetchFailed } from '../core/errors/swarmloop-error';
import { renderMergeRequest } from '../steps/merge-request/record';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { answered } from '../steps/shared/questions/answers';
import { questionFor } from '../steps/implement/split/questions';
import { PipelineModule } from './pipeline.module';
import { CommandService } from './commands/command.service';
import { PipelineService } from './pipeline.service';
import { PlannerOwnTurn } from './planner/own-turn';
import { PlannerTurns } from './planner/turns';
import { backgroundWork } from '../core/runtime/background-work';
import { RunDriver } from './lifecycle/driving/run-driver';

describe('pipeline service', () => {
  it('continues Resume requested by the shared automatic rebase action without starting a second runner', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-rebase-resume-'));
    const app = await boot(root);
    try {
      const runs = app.get(RunRepository);
      const run = await runs.begin('PROJ-79', 'pipeline');
      run.status = 'waiting';
      await storeRun(runs, run);
      const executed: string[] = [];
      jest.spyOn(app.get(PipelineStep), 'execute').mockImplementation(async () => {
        executed.push('PROJ-79');
        if (executed.length === 1) return { exitCode: 0, message: 'rebase completed', resume: true };
        const fresh = (await runs.findRun('PROJ-79'))!;
        fresh.currentStep = 'done';
        fresh.status = 'done';
        await storeRun(runs, fresh);
        return { exitCode: 0, message: 'CI passed' };
      });
      const result = await app.get(PipelineService).runThrough('PROJ-79');
      expect(result.message).toBe('CI passed');
      expect(executed).toEqual(['PROJ-79', 'PROJ-79']);
    } finally {
      await app.close();
    }
  });

  it('rejects a path on a step that does not take one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-path-'));
    const app = await boot(root);
    try {
      const result = await app.get(PipelineService).step('plan', 'PROJ-60', { path: root });
      expect(result).toEqual({ exitCode: 1, message: 'path is only valid for code-review' });
    } finally {
      await app.close();
    }
  });

  it('rejects a prompt on a step that does not take one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-prompt-'));
    const app = await boot(root);
    try {
      const result = await app.get(PipelineService).step('plan', 'PROJ-61', { prompt: 'Use the other parser' });
      expect(result).toEqual({ exitCode: 1, message: 'prompt is only valid for requirements' });
    } finally {
      await app.close();
    }
  });

  it('revises the stored requirements when instructions go to prepare', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-revise-'));
    const app = await boot(root);
    try {
      const pipeline = app.get(PipelineService);
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const seeded = await runs.begin('PROJ-62', 'prepare');
      seeded.status = 'waiting';
      seeded.currentStep = 'prepare';
      await storeRun(runs, seeded);
      await documents.putDocument(
        seeded,
        'requirements',
        withPlan('{"prompt":"ship the field"}\n', { name: '', overview: '', items: ['add the field'], decision: null }),
      );
      await pipeline.replay('PROJ-62', 'prepare', 'Narrow the scope');
      const body = await documents.latestBody('PROJ-62', 'requirements');
      expect((JSON.parse(body ?? '{}') as { plan: { decision: string } }).plan.decision).toBe('revise');
      await settle();
    } finally {
      await app.close();
    }
  });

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

  it('charges an abandoned code-review run through its step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-abandon-'));
    const app = await boot(root);
    try {
      const runs = app.get(RunRepository);
      const seeded = await runs.begin('PROJ-63', 'code-review');
      seeded.status = 'running';
      seeded.currentStep = 'code-review';
      await storeRun(runs, seeded);
      await seedCall(app.get(AgentCallRepository), {
        runKey: 'PROJ-63',
        step: 'code-review-quality',
        attemptId: seeded.activeAttempt!,
        usd: 0.75,
        output: 12,
      });
      app.get(CommandService).register('resume', () => Promise.resolve(undefined));
      await app.get(PipelineService).onApplicationBootstrap();
      const stored = (await runs.findRun('PROJ-63'))!;
      expect(stored.status).toBe('waiting');
      expect(await app.get(VisitRepository).listStats(stored.id)).toMatchObject([
        { step: 'code-review', usd: 0.75, tokensOut: 12 },
      ]);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('logs a run that fails outside its step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-drive-'));
    const app = await boot(root);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      jest.spyOn(app.get(CodeReviewStep), 'execute').mockRejectedValue(new Error('boom'));
      const pipeline = app.get(PipelineService);
      const started = await pipeline.startDetached('PROJ-64', { path: root }, 'code-review');
      expect(started).toEqual({ kind: 'started' });
      await settle();
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/^E-[0-9a-z]{8} PROJ-64 failed: \nError: boom/));
    } finally {
      error.mockRestore();
      await app.close();
    }
  });

  it('keeps the wait of a waiting run whose drive throws, shows the failed pass and clears it after a good drive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-pass-failure-'));
    const app = await boot(root);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const runs = app.get(RunRepository);
      const waiting = await runs.begin('PROJ-67', 'code-review');
      writeRunState(waiting, { status: 'waiting', currentStep: 'code-review' });
      await storeRun(runs, waiting);
      const before = (await runs.findRun('PROJ-67'))!;
      const execute = jest.spyOn(app.get(CodeReviewStep), 'execute').mockRejectedValue(new Error('boom\nsecond line'));
      const pipeline = app.get(PipelineService);
      await pipeline.startDetached('PROJ-67', { path: root }, 'code-review');
      await settle();
      const failed = (await runs.findRun('PROJ-67'))!;
      expect(failed.status).toBe('waiting');
      expect(failed.stateReason).toBe(before.stateReason);
      expect(failed.revision).toBe(before.revision);
      expect(parsePassFailure(failed.lastPassFailure)).toMatchObject({
        message: expect.stringMatching(/^code-review failed: boom \(E-[0-9a-z]{8}\)$/),
        errorId: expect.stringMatching(/^E-[0-9a-z]{8}$/),
        since: expect.any(String),
      });
      const first = parsePassFailure(failed.lastPassFailure)!;
      const earlier = { ...first, since: '2020-01-01T00:00:00.000Z' };
      await app
        .get(DataSource)
        .getRepository(RunEntity)
        .update({ key: 'PROJ-67' }, { lastPassFailure: JSON.stringify(earlier) });
      await pipeline.startDetached('PROJ-67', { path: root }, 'code-review');
      await settle();
      const again = parsePassFailure((await runs.findRun('PROJ-67'))!.lastPassFailure)!;
      expect(again.since).toBe(earlier.since);
      expect(again.errorId).not.toBe(first.errorId);
      execute.mockResolvedValue({ exitCode: 0, message: 'reviewed' });
      await pipeline.startDetached('PROJ-67', { path: root }, 'code-review');
      await settle();
      expect((await runs.findRun('PROJ-67'))?.lastPassFailure).toBeNull();
    } finally {
      error.mockRestore();
      await app.close();
    }
  });

  it('logs a failed write of the failed pass, keeps the wait and settles the drive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-pass-write-'));
    const app = await boot(root);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const runs = app.get(RunRepository);
      const waiting = await runs.begin('PROJ-68', 'code-review');
      writeRunState(waiting, { status: 'waiting', currentStep: 'code-review' });
      await storeRun(runs, waiting);
      jest.spyOn(app.get(CodeReviewStep), 'execute').mockRejectedValue(new Error('boom'));
      jest.spyOn(runs, 'recordPassFailure').mockRejectedValue(new Error('database is locked'));
      const pipeline = app.get(PipelineService);
      await pipeline.startDetached('PROJ-68', { path: root }, 'code-review');
      await settle();
      expect((await runs.findRun('PROJ-68'))?.status).toBe('waiting');
      expect(error).toHaveBeenCalledWith('PROJ-68 could not record its failed pass: database is locked');
    } finally {
      error.mockRestore();
      await app.close();
    }
  });

  it('stores a redacted crash with its error id and logs the same id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-crash-'));
    const app = await boot(root);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const runs = app.get(RunRepository);
      jest.spyOn(app.get(CodeReviewStep), 'execute').mockImplementation(async () => {
        const run = await runs.begin('PROJ-66', 'code-review');
        run.status = 'running';
        run.currentStep = 'code-review';
        run.ownerPid = process.pid;
        await storeRun(runs, run);
        throw new Error('push to https://user:pass@host/x failed with ghp_abc123\nsecond line');
      });
      const pipeline = app.get(PipelineService);
      await pipeline.startDetached('PROJ-66', { path: root }, 'code-review');
      await settle();
      const run = await runs.findRun('PROJ-66');
      const documents = await app.get(DocumentRepository).listDocuments(run?.id ?? 0);
      const bodies = documents.filter((document) => document.kind === 'error').map((document) => document.body);
      expect(bodies).toHaveLength(1);
      expect(run?.lastPassFailure).toBeNull();
      const match = /^code-review failed: (.*) \((E-[0-9a-z]{8})\)\n$/.exec(bodies[0]);
      expect(match?.[1]).toBe('push to https://***@host/x failed with ***');
      const logged = String(error.mock.calls[0][0]);
      expect(logged.startsWith(`${match?.[2]} `)).toBe(true);
      expect(logged).not.toContain('ghp_abc123');
      expect(logged).not.toContain('user:pass');
    } finally {
      error.mockRestore();
      await app.close();
    }
  });

  it('takes the messages of a run that is not done in the planner own turn, and a done run in the plan step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-take-'));
    const app = await boot(root);
    try {
      const runs = app.get(RunRepository);
      const waiting = await runs.begin('PROJ-81', 'implement');
      writeRunState(waiting, { status: 'waiting', currentStep: 'implement' });
      await storeRun(runs, waiting);
      const done = await runs.begin('PROJ-82', 'done');
      writeRunState(done, { status: 'done', currentStep: 'done' });
      await storeRun(runs, done);
      const own = jest.spyOn(app.get(PlannerOwnTurn), 'take').mockResolvedValue();
      const planTurn = jest.spyOn(app.get(PlannerTurns), 'take').mockResolvedValue('none');
      const pipeline = app.get(PipelineService);
      pipeline.takeMessages('PROJ-81');
      pipeline.takeMessages('PROJ-82');
      await backgroundWork.settled();
      expect(own.mock.calls.map(([key]) => key)).toEqual(['PROJ-81']);
      expect(planTurn.mock.calls.map(([key]) => key)).toEqual(['PROJ-82']);
    } finally {
      await app.close();
    }
  });

  it('passes the outage key of a message turn to the take', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-outage-'));
    const app = await boot(root);
    try {
      const runs = app.get(RunRepository);
      const waiting = await runs.begin('PROJ-83', 'implement');
      writeRunState(waiting, { status: 'waiting', currentStep: 'implement' });
      await storeRun(runs, waiting);
      const own = jest.spyOn(app.get(PlannerOwnTurn), 'take').mockResolvedValue();
      app.get(PipelineService).takeMessages('PROJ-83', 'host-message-1-2026-01-01T00:08:00.000Z');
      await backgroundWork.settled();
      expect(own).toHaveBeenCalledWith('PROJ-83', expect.any(Function), 'host-message-1-2026-01-01T00:08:00.000Z');
    } finally {
      await app.close();
    }
  });

  it('settles when a detached run releases its key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-idle-'));
    const app = await boot(root);
    let finish!: () => void;
    let executing!: () => void;
    const executionStarted = new Promise<void>((resolve) => {
      executing = resolve;
    });
    try {
      jest.spyOn(app.get(CodeReviewStep), 'execute').mockImplementation(
        () =>
          new Promise((resolve) => {
            executing();
            finish = () => resolve({ exitCode: 0, message: 'done' });
          }),
      );
      const pipeline = app.get(PipelineService);
      await pipeline.startDetached('PROJ-65', { path: root }, 'code-review');
      await executionStarted;
      const idle = backgroundWork.settled();
      let settled = false;
      void idle.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      finish();
      await idle;
      expect(settled).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('logs a detached drive whose failure cannot be recorded, so the failure is not lost', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-drive-failed-'));
    const app = await boot(root);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const drive = jest.spyOn(RunDriver.prototype, 'drive').mockImplementation(async () => {
      const runs = app.get(RunRepository);
      const running = await runs.begin('PROJ-64', 'code-review');
      writeRunState(running, { status: 'running', currentStep: 'code-review', ownerPid: process.pid });
      await storeRun(runs, running);
      throw new Error('drive broke');
    });
    const finalize = jest.spyOn(VisitRepository.prototype, 'finalize').mockRejectedValue(new Error('disk full'));
    try {
      await app.get(PipelineService).startDetached('PROJ-64', { path: root }, 'code-review');
      await settle();
      expect(error).toHaveBeenCalledWith('PROJ-64 drive failed: disk full');
    } finally {
      finalize.mockRestore();
      drive.mockRestore();
      error.mockRestore();
      await app.close();
    }
  });

  it('answers a Replay whose drive does not leave in 20 s as stopped, and starts nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-pipeline-replay-held-'));
    const app = await boot(root);
    let finish: () => void = () => undefined;
    let executing!: () => void;
    const executionStarted = new Promise<void>((resolve) => {
      executing = resolve;
    });
    try {
      jest.spyOn(app.get(CodeReviewStep), 'execute').mockImplementation(
        () =>
          new Promise((resolve) => {
            executing();
            finish = () => resolve({ exitCode: 0, message: 'done' });
          }),
      );
      const runs = app.get(RunRepository);
      const seeded = await runs.begin('PROJ-69', 'code-review');
      writeRunState(seeded, { status: 'waiting' });
      await storeRun(runs, seeded);
      const pipeline = app.get(PipelineService);
      await pipeline.startDetached('PROJ-69', { path: root }, 'code-review');
      await executionStarted;
      const running = (await runs.findRun('PROJ-69'))!;
      writeRunState(running, { status: 'running', currentStep: 'code-review', ownerPid: process.pid });
      await storeRun(runs, running);
      const start = jest.spyOn(pipeline, 'startDetached');
      const stopping = new Promise<void>((resolve) => {
        jest.spyOn(app.get(SandboxService), 'stopRun').mockImplementationOnce(async () => {
          resolve();
          return 'gone';
        });
      });
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      let replayed: unknown;
      try {
        const replaying = pipeline.replay('PROJ-69', 'prepare', 'Narrow the scope');
        // The 20 s limit is set once the stop has reached the containers; one advance past it gives up the wait.
        await stopping;
        await jest.advanceTimersByTimeAsync(20_200);
        replayed = await replaying;
      } finally {
        jest.useRealTimers();
      }

      expect(replayed).toEqual({ kind: 'stopped' });
      expect(start).not.toHaveBeenCalled();
    } finally {
      finish();
      await settle();
      await app.close();
    }
  });
});

/** A started step runs in the background. Wait for it to release the key before the app closes. */
async function settle(): Promise<void> {
  await backgroundWork.settled();
}

async function boot(root: string): Promise<TestingModule> {
  await seedMigratedDatabase(root);
  await writeEnvOverrides(root, {
    REQUIREMENTS_VIA: 'direct',
    GITLAB_BASE_URL: '',
    GITHUB_BASE_URL: '',
    MAX_RETURNS: '3',
    MAX_RUN_USD: '25',
    AGENTS_PLAN: 'cursor:opus-5.5-extra-high',
    AGENTS_IMPLEMENT: 'cursor:grok-4.7',
    AGENTS_REVIEW: 'cursor:opus-5.5-extra-high',
    SWARMLOOP_ROOT: root,
  });
  return Test.createTestingModule({
    imports: [SwarmloopConfigModule.forRoot(join(root, '.env')), PipelineModule],
  })
    .overrideProvider(AGENT_RUNNER)
    .useValue({ run: jest.fn() })
    .overrideProvider(SandboxService)
    .useValue({
      assertReady: jest.fn().mockResolvedValue(undefined),
      attemptRunning: jest.fn().mockResolvedValue(false),
      stopRun: jest.fn().mockResolvedValue('gone'),
    })
    .compile();
}
