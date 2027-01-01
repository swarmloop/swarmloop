import { ERROR_CODES } from '../../contract/reasons/error-codes';
import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { setAgain } from '../../history/step-status';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { CommandService } from '../../pipeline/commands/command.service';
import { REASON } from '../../contract/states/run-state';
import { storedState, writeRunState } from '../../history/run-state';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import type { IssueTracker } from '../../integrations/issue-tracker/issue-tracker';
import { ISSUE_TRACKER } from '../../integrations/issue-tracker/tokens';
import { PHASES } from '../../contract/steps/steps';
import { RunAnswersService } from './run-answers.service';
import { RunCommandsService } from './run-commands.service';
import { RunSubtaskCommandsService } from './run-subtask-commands.service';
import { CommandRepository } from '../../history/commands/command.repository';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import type { Interrupted } from '../../pipeline/lifecycle/interrupt/running';
import { RunQueriesService } from '../run-queries/run-queries.service';
import { httpStatus } from '../runs.controller';
import { save, visit } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';
import type { Subtask } from '../../contract/steps/subtask';

/** A run that waits on a rebase conflict the agent does not hold: a person's Replay is all it offers. */
async function waitsOnConflict(runs: RunRepository, key: string, step: string): Promise<void> {
  const run = await save(runs, key, step, 'blocked');
  writeRunState(run, {
    status: 'waiting',
    reason: { code: ERROR_CODES.REBASE_CONFLICT, message: 'the rebase stopped at a conflict' },
  });
  await storeRun(runs, run);
}

describe('runs api', () => {
  it('lists runs newest first and draws a return edge', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'alpha', 'prepare', 'waiting');
      const second = await save(runs, 'beta', 'implement', 'waiting', 2);
      await save(runs, 'alpha', 'prepare', 'waiting');
      const listed = await app.get(RunQueriesService).list();
      expect(listed.runs.map((run) => run.key)).toEqual(['beta', 'alpha']);
      const flow = await app.get(RunQueriesService).flow('beta');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.current)?.name).toBe('implement');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'prepare')?.status).toBe('done');
      expect(flow.sentence).toBe('It waits for you: the run was returned, and it goes on when you press Resume.');
      expect(flow.returns).toEqual([{ counter: 'review', count: 2, from: 'code-review', to: 'implement' }]);
      expect(second.attemptsReview).toBe(2);
    } finally {
      await app.close();
    }
  });

  it('plans the row that holds the key, without opening the next session, when asked to keep the key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-keep-'));
    const app = await seededBoot(root);
    try {
      await app.get(RunRepository).openWaiting('task-1', '/target');
      const runs = app.get(RunCommandsService);
      expect((await runs.plan({ key: 'task-1', prompt: 'Ship it', projects: ['demo'] })).key).toBe('task-1--2');
      expect((await runs.plan({ key: 'task-1', prompt: 'Ship it', projects: ['demo'] }, null, true)).key).toBe(
        'task-1',
      );
    } finally {
      await app.close();
    }
  });

  it('asks the tracker for the keys of the person who plans a run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-actor-'));
    const app = await seededBoot(root);
    try {
      const tracker = app.get<IssueTracker>(ISSUE_TRACKER);
      const keys = jest.spyOn(tracker, 'ticketKeys').mockResolvedValue(['PROJ-9']);
      const runs = app.get(RunCommandsService);
      expect(await runs.ticketKeys({ prompt: 'Do PROJ-9' }, 'ann')).toEqual({ keys: ['PROJ-9'] });
      expect(keys).toHaveBeenLastCalledWith('Do PROJ-9', 'ann');
      expect((await runs.plan({ prompt: 'Do PROJ-9', projects: ['demo'] }, 'bob')).key).toBe('PROJ-9');
      expect(keys).toHaveBeenLastCalledWith('Do PROJ-9', 'bob');
    } finally {
      await app.close();
    }
  });

  it('names a run from the first line of the prompt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-name-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const runs = app.get(RunQueriesService);
      const long = `${'a'.repeat(120)}bc`;
      const named = await save(runRepository, 'named', 'prepare', 'waiting');
      named.prompt = 'Ship the field\nmore than the first line';
      await storeRun(runRepository, named);
      const cut = await save(runRepository, 'cut', 'prepare', 'waiting');
      cut.prompt = `${long}\nrest`;
      await storeRun(runRepository, cut);
      const blank = await save(runRepository, 'blank', 'prepare', 'waiting');
      blank.prompt = '  \n';
      await storeRun(runRepository, blank);
      const listed = await runs.list();
      const byKey = Object.fromEntries(listed.runs.map((run) => [run.key, run.name]));
      expect(byKey.named).toBe('Ship the field');
      expect(byKey.cut).toBe('a'.repeat(120));
      expect(byKey.blank).toBe('blank');
      expect((await runs.flow('named')).name).toBe(byKey.named);
      expect((await runs.flow('cut')).name).toBe(byKey.cut);
      expect((await runs.flow('blank')).name).toBe(byKey.blank);
    } finally {
      await app.close();
    }
  });

  it('stores answers and then allows resume', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-answers-'));
    let claimed = false;
    const pipeline = {
      startDetached: jest.fn(async () => {
        claimed = true;
        return { kind: 'started' };
      }),
      claimed: () => claimed,
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runRepository = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const run = await save(runRepository, 'proj-3', 'research', 'waiting');
      await documents.putDocument(run, 'questions', '- which limit\n');
      runRepository.notify('proj-3');
      const runs = app.get(RunCommandsService);
      await expect(runs.resume('proj-3')).rejects.toBeInstanceOf(BadRequestException);
      const answered = await app
        .get(RunAnswersService)
        .answers('proj-3', { answers: [{ kind: 'question', id: 'which limit', body: 'three' }] }, 'person');
      expect(answered.resume).toBe('running');
      expect(await documents.latestBody('proj-3', 'answers')).toContain('answer: The person answered: three');
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-3');
    } finally {
      await app.close();
    }
  });

  it('replays a chosen step with the new prompt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-replay-'));
    const pipeline = {
      startDetached: jest.fn(),
      replay: jest.fn().mockResolvedValue({ kind: 'started' }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'proj-11', 'implement-improve', 'failed');
      const result = await app.get(RunCommandsService).replay('proj-11', 'implement', 'Use the other parser');
      expect(result).toEqual({ key: 'proj-11', status: 'started' });
      expect(httpStatus(result)).toBe(202);
      expect(pipeline.replay).toHaveBeenCalledWith(
        'proj-11',
        'implement',
        'Use the other parser',
        undefined,
        expect.any(Function),
        undefined,
      );
    } finally {
      await app.close();
    }
  });

  it('refuses a planner replay of a run a person stopped and keeps it stopped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-replay-stopped-'));
    const pipeline = { startDetached: jest.fn(), replay: jest.fn(), stop: jest.fn() };
    const app = await seededBoot(root, pipeline);
    try {
      const repository = app.get(RunRepository);
      const saved = await save(repository, 'proj-14', 'implement', 'blocked');
      saved.epicAt = '2026-01-01T00:00:00.000Z';
      writeRunState(saved, { status: 'stopped', reason: { code: REASON.stopped, message: 'Stopped.' } });
      await storeRun(repository, saved);
      const before = (await repository.findRun('proj-14'))?.generation;
      await expect(
        app.get(RunCommandsService).replay('proj-14', 'implement', 'Try again', undefined, { by: 'planner', level: 0 }),
      ).rejects.toThrow("proj-14 is stopped. implement was not started; only a person's Resume starts it");
      expect(pipeline.replay).not.toHaveBeenCalled();
      expect(pipeline.stop).not.toHaveBeenCalled();
      const after = await repository.findRun('proj-14');
      expect(after?.generation).toBe(before);
      expect(storedState(after as NonNullable<typeof after>).reason?.code).toBe(REASON.stopped);
    } finally {
      await app.close();
    }
  });

  it('starts a replay of a stopped run when the person asks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-replay-person-'));
    const pipeline = {
      startDetached: jest.fn(),
      replay: jest.fn().mockResolvedValue({ kind: 'started' }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      const repository = app.get(RunRepository);
      const saved = await save(repository, 'proj-15', 'implement', 'blocked');
      writeRunState(saved, { status: 'stopped', reason: { code: REASON.stopped, message: 'Stopped.' } });
      await storeRun(repository, saved);
      const start = { by: 'person', level: null } as const;
      await app.get(RunCommandsService).replay('proj-15', 'implement', 'Try again', undefined, start);
      expect(pipeline.replay).toHaveBeenCalledWith(
        'proj-15',
        'implement',
        'Try again',
        start,
        expect.any(Function),
        undefined,
      );
    } finally {
      await app.close();
    }
  });

  it('names a run from a typed key, and from a slug when the prompt only looks like a key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-slug-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunCommandsService);
      const prompt = 'Use UTF-8, SHA-256, ISO-8601, GPT-4 and CVE-2026-1234';
      const plain = await runs.plan({ prompt, projects: ['demo'] });
      expect(plain.key).toMatch(/^run-/);
      const typed = await runs.plan({ key: 'PROJ-123', prompt, projects: ['demo'] });
      expect(typed.key).toBe('PROJ-123');
      expect(await runs.ticketKeys({ prompt })).toEqual({ keys: [] });
      expect(await runs.ticketKeys({ prompt, key: 'PROJ-123' })).toEqual({ keys: ['PROJ-123'] });
    } finally {
      await app.close();
    }
  });

  it('keeps the original phase list and records a different replay', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-phases-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      // The replay runs its `before` once the step has left, as the pipeline does.
      replay: jest.fn(async (_key, _name, _prompt, _start, before?: () => Promise<void>) => {
        await before?.();
        return { kind: 'started' };
      }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunCommandsService);
      const runRepository = app.get(RunRepository);
      const flows = app.get(FlowRepository);
      await runs.start({
        key: 'proj-12',
        prompt: 'Review the checkout',
        phases: ['planning', 'code-review'],
        projects: ['demo'],
      });
      const data = app.get(DataSource);
      const started = await runRepository.findRun('proj-12');
      // One step before the replayed one, which the replay leaves out, and one inside it, which it keeps.
      await data.transaction((manager) => setAgain(manager, started?.id ?? 0, ['checks', 'commit']));
      await runs.replay('proj-12', 'code-review', 'Skip the pipeline', ['planning', 'code-review', 'ci']);
      const run = await runRepository.findRun('proj-12');
      const again = await data.query<{ step: string }[]>(
        "SELECT step FROM step_stats WHERE run_id = $1 AND status = 'again' ORDER BY step",
        [run?.id ?? 0],
      );
      expect(again).toEqual([{ step: 'commit' }]);
      const rows = await flows.listFlows(run?.id ?? 0);
      expect(rows.map((row) => ({ phases: JSON.parse(row.phases) as string[], fromStep: row.fromStep }))).toEqual([
        { phases: ['planning', 'code-review'], fromStep: null },
        { phases: ['planning', 'code-review', 'ci'], fromStep: 'code-review' },
      ]);
      await expect(runs.start({ key: 'proj-13', prompt: 'Nope', phases: ['nope'] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    } finally {
      await app.close();
    }
  });

  it('stops a running step without starting it again', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-stop-'));
    const pipeline = {
      startDetached: jest.fn(),
      stop: jest.fn().mockResolvedValue({ kind: 'stopped' }),
    };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'proj-9', 'implement-improve', 'running');
      const result = await app.get(RunCommandsService).stop('proj-9', 'octocat');
      expect(result).toEqual({ key: 'proj-9', status: 'stopped' });
      expect(httpStatus(result)).toBe(200);
      expect(pipeline.stop).toHaveBeenCalledWith('proj-9', 'octocat');
      expect(pipeline.startDetached).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  describe('a run with a subtask run', () => {
    /** A parent that waits at implement with one child, whose plan split (epicAt set) or not. */
    async function withChild(epicAt: string | null, pipeline: { startDetached: jest.Mock; stop: jest.Mock }) {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-epic-mark-'));
      const app = await seededBoot(root, pipeline);
      const runs = app.get(RunRepository);
      const parent = await save(runs, 'proj-mark', 'implement', 'waiting');
      parent.epicAt = epicAt;
      await storeRun(runs, parent);
      const child = await save(runs, 'proj-mark-a', 'implement', 'waiting');
      child.parentRunId = parent.id;
      child.taskId = 'a';
      await storeRun(runs, child);
      return { app, runs };
    }

    it.each([
      ['stops the subtasks of a run whose plan split', '2026-01-01T00:00:00.000Z', ['proj-mark-a']],
      ['leaves the subtasks of a run whose plan did not split', null, []],
    ])('%s', async (_name, epicAt, stopped) => {
      const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
      const { app } = await withChild(epicAt, pipeline);
      try {
        const seen: string[] = [];
        app.get(CommandService).register('stop', async (key) => {
          seen.push(key);
          return { key, status: 'stopped' };
        });
        await app.get(RunCommandsService).stop('proj-mark');
        expect(seen).toEqual(stopped);
      } finally {
        await app.close();
      }
    });

    it.each([
      ['removes the subtask runs of a run whose plan split', '2026-01-01T00:00:00.000Z', false],
      ['leaves the subtask runs of a run whose plan did not split', null, true],
    ])('%s', async (_name, epicAt, kept) => {
      const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
      const { app, runs } = await withChild(epicAt, pipeline);
      try {
        const commands = app.get(RunCommandsService);
        app.get(CommandService).register('remove', (key) => commands.remove(key));
        await commands.remove('proj-mark');
        expect(await runs.findRun('proj-mark')).toBeNull();
        expect(!!(await runs.findRun('proj-mark-a'))).toBe(kept);
      } finally {
        await app.close();
      }
    });
  });

  it('does not resume a run that waits on a rebase conflict Resume cannot continue', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-blocked-'));
    const app = await seededBoot(root);
    try {
      await waitsOnConflict(app.get(RunRepository), 'proj-4', 'prepare');
      await expect(app.get(RunCommandsService).resume('proj-4')).rejects.toBeInstanceOf(ConflictException);
    } finally {
      await app.close();
    }
  });

  it('resumes a blocked looping step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-loop-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      claimed: () => false,
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const run = await save(runs, 'proj-loop', 'code-review', 'blocked');
      writeRunState(run, { status: 'waiting', reason: { code: REASON.loopLimit, message: 'blocked' } });
      await storeRun(runs, run);
      const flow = await app.get(RunQueriesService).flow('proj-loop');
      expect(flow.resume).toBe('ready');
      await app.get(RunCommandsService).resume('proj-loop');
      expect(pipeline.startDetached).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('still resumes a code-review that an older server blocked as not fitting the call budget', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-fit-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      claimed: () => false,
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const run = await save(runs, 'proj-fit', 'code-review', 'blocked');
      await documents.putDocument(run, 'error', 'code-review does not fit\n');
      writeRunState(run, { status: 'waiting', reason: { code: REASON.didNotFit, message: 'blocked' } });
      await storeRun(runs, run);
      const flow = await app.get(RunQueriesService).flow('proj-fit');
      expect(flow.resume).toBe('ready');
      expect(flow.sentence).not.toContain('agent-call budget');
      await app.get(RunCommandsService).resume('proj-fit');
      expect(pipeline.startDetached).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('resumes a block from a repeated required check into implement-improve with the stored notes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-check-'));
    const pipeline = {
      startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      claimed: () => false,
    };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const run = await save(runs, 'proj-check', 'implement-improve', 'blocked');
      await documents.putDocument(run, 'issues', '- the unit test for the field fails\n');
      await documents.putDocument(run, 'error', 'repo: npm test failed again on unchanged files after a relaunch\n');
      writeRunState(run, { status: 'failed', reason: { code: REASON.checkFailed, message: 'blocked' } });
      await storeRun(runs, run);
      runs.notify('proj-check');
      const flow = await app.get(RunQueriesService).flow('proj-check');
      expect(flow.resume).toBe('ready');
      expect(flow.state).toBe('failed');
      expect(flow.stateReason?.code).toBe('CHECK_FAILED');
      expect(flow.actions).toEqual(['resume', 'replay', 'rebase']);
      expect(flow.sentence).toContain('Resume returns to implementation with the stored notes');
      await expect(app.get(RunCommandsService).resume('proj-check')).resolves.toEqual({
        key: 'proj-check',
        status: 'started',
      });
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-check', {});
      expect(await documents.latestBody('proj-check', 'issues')).toBe('- the unit test for the field fails\n');
      expect((await runs.findRun('proj-check'))?.currentStep).toBe('implement-improve');
    } finally {
      await app.close();
    }
  });

  it('offers only Replay on a block that Resume cannot continue', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-actions-'));
    const app = await seededBoot(root);
    try {
      await waitsOnConflict(app.get(RunRepository), 'proj-prepare', 'prepare');
      const flow = await app.get(RunQueriesService).flow('proj-prepare');
      expect(flow.resume).toBe('blocked');
      expect(flow.actions).toEqual(['replay', 'rebase']);
    } finally {
      await app.close();
    }
  });

  it('keeps the prompt when a checkout starts code review', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-path-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const path = join(root, 'worktrees', 'checkout');
      const started = await app.get(RunCommandsService).start({ key: 'proj-7', prompt: 'Look here', path });
      expect(httpStatus(started)).toBe(202);
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-7', { path, phases: [...PHASES] }, 'code-review');
      expect((await app.get(RunRepository).findRun('proj-7'))?.prompt).toBe('Look here');
    } finally {
      await app.close();
    }
  });

  it('refuses a path outside the repositories before it creates anything', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-outside-'));
    const pipeline = { startDetached: jest.fn() };
    const app = await seededBoot(root, pipeline);
    try {
      await expect(
        app.get(RunCommandsService).start({ key: 'proj-8', prompt: 'Look here', path: tmpdir() }),
      ).rejects.toThrow('path is outside the repositories');
      expect(pipeline.startDetached).not.toHaveBeenCalled();
      expect(await app.get(RunRepository).findRun('proj-8')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('opens the next session even when an earlier one is still running', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-parked-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const previous = await save(runs, 'PROJ-12', 'code-review', 'failed');
      previous.prompt = 'old brief\n';
      await storeRun(runs, previous);
      await save(runs, 'PROJ-12--2', 'done', 'done');
      const live = await save(runs, 'PROJ-12--3', 'code-review', 'running');
      live.ownerPid = process.pid;
      await storeRun(runs, live);
      const prompt = 'https://example.atlassian.net/browse/PROJ-12\nbranch: feature/PROJ-12-add-export';
      const started = await app.get(RunCommandsService).start({
        prompt,
        phases: ['planning', 'code-review'],
        projects: ['billing-api'],
      });
      expect(httpStatus(started)).toBe(202);
      expect(started.key).toBe('PROJ-12--4');
      expect(pipeline.startDetached).toHaveBeenCalledWith('PROJ-12--4', {
        prompt,
        projects: ['billing-api'],
        phases: ['planning', 'code-review'],
      });
      expect((await runs.findRun('PROJ-12'))?.prompt).toBe('old brief\n');
      expect((await runs.findRun('PROJ-12--3'))?.status).toBe('running');
    } finally {
      await app.close();
    }
  });

  it('opens a new session when the ticket run is done', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-session-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      await save(app.get(RunRepository), 'PROJ-12', 'done', 'done');
      const prompt = 'https://example.atlassian.net/browse/PROJ-12\nbranch: feature/PROJ-12-add-export';
      const started = await app.get(RunCommandsService).start({
        prompt,
        phases: ['planning', 'code-review'],
        projects: ['billing-api'],
      });
      expect(httpStatus(started)).toBe(202);
      expect(started.key).toBe('PROJ-12--2');
      expect(pipeline.startDetached).toHaveBeenCalledWith('PROJ-12--2', {
        prompt,
        projects: ['billing-api'],
        phases: ['planning', 'code-review'],
      });
      expect((await app.get(RunRepository).findRun('PROJ-12'))?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('uses a ticket key from the prompt when no run id is sent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-ticket-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const started = await app
        .get(RunCommandsService)
        .start({ prompt: 'Ship PROJ-15 before Friday', projects: ['demo'] });
      expect(httpStatus(started)).toBe(202);
      expect(started.key).toBe('PROJ-15');
      expect(pipeline.startDetached).toHaveBeenCalledWith('PROJ-15', {
        prompt: 'Ship PROJ-15 before Friday',
        projects: ['demo'],
        phases: [...PHASES],
      });
    } finally {
      await app.close();
    }
  });

  it('assigns a run id when the prompt has no ticket key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-slug-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const started = await app.get(RunCommandsService).start({ prompt: 'Ship the field', projects: ['demo'] });
      expect(started.key).toMatch(/^run-[a-z0-9]+$/);
      expect(pipeline.startDetached).toHaveBeenCalledWith(started.key, {
        prompt: 'Ship the field',
        projects: ['demo'],
        phases: [...PHASES],
      });
    } finally {
      await app.close();
    }
  });

  it('does not ask for a clone while prepare is waiting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-clones-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-9', 'prepare', 'waiting');
      await visits.finishVisit(run, visit('prepare', 'waiting'));
      const flow = await app.get(RunQueriesService).flow('proj-9');
      expect(flow.sentence).toBe('The next continuation prepares the worktrees.');
      expect(flow.items).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('starts a new run in the background', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-start-'));
    const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const started = await app
        .get(RunCommandsService)
        .start({ key: 'proj-5', prompt: 'Ship the field', projects: ['demo'] });
      expect(httpStatus(started)).toBe(202);
      expect(pipeline.startDetached).toHaveBeenCalledWith('proj-5', {
        prompt: 'Ship the field',
        projects: ['demo'],
        phases: [...PHASES],
      });
    } finally {
      await app.close();
    }
  });

  describe('subtasks', () => {
    const task: Subtask = {
      id: 't1',
      title: 'Add the field',
      description: 'Store it.',
      depends: [],
      files: ['src/a.ts'],
      proof: 'a test',
      status: 'pending',
    };

    async function parentRun(app: Awaited<ReturnType<typeof seededBoot>>) {
      const parent = await save(app.get(RunRepository), 'PROJ-300', 'implement', 'waiting');
      parent.projects = 'demo\n';
      await storeRun(app.get(RunRepository), parent);
      const documents = app.get(DocumentRepository);
      await documents.putDocument(
        parent,
        'requirements',
        `${JSON.stringify({ prompt: 'Ship the field\n', tickets: [{ key: 'PROJ-300', summary: 'Ship the field' }] })}\n`,
      );
      await documents.putDocument(parent, 'contract', '- decided: use a column\n');
      return parent;
    }

    it('makes one run for one task, however often it is started', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-subtask-'));
      const started: string[] = [];
      const pipeline = {
        startDetached: jest.fn(async (key: string) => {
          started.push(key);
          return { kind: 'started' };
        }),
      };
      const app = await seededBoot(root, pipeline);
      try {
        const parent = await parentRun(app);
        const commands = app.get(RunSubtaskCommandsService);
        const first = await commands.startSubtask(parent, task);
        const second = await commands.startSubtask(parent, task);

        expect(second).toEqual(first);
        expect(first.key).toBe('PROJ-300-t1');
        expect(started).toEqual(['PROJ-300-t1']);
        expect(
          (await app.get(FlowRepository).listFlows((await app.get(RunRepository).findRun('PROJ-300-t1'))!.id)).length,
        ).toBe(1);
        const row = await app.get(RunRepository).findRun('PROJ-300-t1');
        expect(row).toMatchObject({ parentRunId: parent.id, taskId: 't1' });
        expect((await app.get(RunRepository).childLines(parent)).map((run) => run.key)).toEqual(['PROJ-300-t1']);
      } finally {
        await app.close();
      }
    });

    it('starts from the task, the parent brief and one branch line, without the contract', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-subtask-prompt-'));
      const pipeline = { startDetached: jest.fn().mockResolvedValue({ kind: 'started' }) };
      const app = await seededBoot(root, pipeline);
      try {
        await app.get(RunSubtaskCommandsService).startSubtask(await parentRun(app), task);

        const [key, start] = pipeline.startDetached.mock.calls[0] as [string, { prompt: string; projects: string[] }];
        expect(key).toBe('PROJ-300-t1');
        expect(start.projects).toEqual(['demo']);
        expect(start.prompt).toContain('Add the field');
        expect(start.prompt).toContain('Store it.');
        expect(start.prompt).toContain('files: src/a.ts');
        expect(start.prompt).toContain('proof: a test');
        expect(start.prompt).toContain('Ship the field');
        expect(start.prompt.match(/^branch: /gm)).toEqual(['branch: ']);
        expect(start.prompt).toContain('branch: feature/PROJ-300-ship-the-field');
        expect(start.prompt).not.toContain('use a column');
      } finally {
        await app.close();
      }
    });

    it('lists a subtask with its parent key and the parent page names its parent', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-subtask-list-'));
      const app = await seededBoot(root, {
        startDetached: jest.fn().mockResolvedValue({ kind: 'started' }),
      });
      try {
        await app.get(RunSubtaskCommandsService).startSubtask(await parentRun(app), task);

        const queries = app.get(RunQueriesService);
        const listed = (await queries.list()).runs;
        const subtasks = (await queries.list({ part: 'all', q: '', parent: 'PROJ-300' })).runs;
        expect(subtasks.find((run) => run.key === 'PROJ-300-t1')).toMatchObject({
          parentKey: 'PROJ-300',
          taskId: 't1',
        });
        expect(listed.find((run) => run.key === 'PROJ-300')).not.toHaveProperty('parentKey');
        expect((await queries.flow('PROJ-300-t1')).parentKey).toBe('PROJ-300');
      } finally {
        await app.close();
      }
    });
  });

  describe('Skip task', () => {
    const taskList = ['a', 'b'].map((id) => ({
      id,
      title: id,
      description: '',
      depends: [],
      files: [`src/${id}.ts`],
      proof: 'p',
      status: 'running',
    }));

    it.each([
      ['failed', 'failed'],
      ['blocked', 'blocked'],
      ['running', 'running'],
    ])('closes a %s child: it shows skipped and every command on it is refused', async (_name, status) => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-skip-'));
      const app = await seededBoot(root);
      try {
        const runs = app.get(RunRepository);
        const parent = await save(runs, 'proj-skip', 'implement', 'waiting');
        parent.epicAt = '2026-01-01T00:00:00.000Z';
        await storeRun(runs, parent);
        await app.get(DocumentRepository).putDocument(parent, 'subtasks', `${JSON.stringify(taskList)}\n`);
        const child = await save(runs, 'proj-skip-a', 'implement', status);
        child.parentRunId = parent.id;
        child.taskId = 'a';
        await storeRun(runs, child);

        const hold = { stopped: () => false, release: () => undefined };
        const interrupt = async (): Promise<Interrupted> => ({ kind: 'left', hold });
        const unused = () => Promise.reject(new Error('a skip neither opens nor launches a part'));
        app.get(SubtaskPort).register({
          open: unused,
          launch: unused,
          interrupt,
          supersede: (runId) => app.get(CommandRepository).supersede(runId),
        });
        await app.get(RunSubtaskCommandsService).skipTask('proj-skip', 'a', 'cmd-1');

        expect(storedState((await runs.findRun('proj-skip-a'))!)).toMatchObject({ state: 'done', outcome: 'skipped' });
        expect(storedState((await runs.findRun('proj-skip-a'))!).reason?.code).toBe(REASON.skipped);
        const commands = app.get(CommandService);
        for (const type of ['resume', 'replay', 'rebase'] as const) {
          await expect(commands.submit(type, 'proj-skip-a', { step: 'implement', prompt: 'x' })).rejects.toThrow(
            'this task was skipped',
          );
        }
        await expect(app.get(RunSubtaskCommandsService).skipTask('proj-skip', 'a', 'cmd-1')).resolves.toBeDefined();
      } finally {
        await app.close();
      }
    });
  });

  it('answers a resume of a running split parent as started, and of any other running run as already running', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-pass-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const parent = await save(runs, 'proj-pass', 'implement', 'running');
      parent.epicAt = '2026-01-01T00:00:00.000Z';
      parent.ownerPid = process.pid;
      await storeRun(runs, parent);
      const child = await save(runs, 'proj-pass-a', 'research', 'running');
      child.parentRunId = parent.id;
      child.taskId = 'a';
      await storeRun(runs, child);
      const plain = await save(runs, 'proj-plain', 'implement', 'running');
      plain.ownerPid = process.pid;
      await storeRun(runs, plain);
      const commands = app.get(RunCommandsService);

      await expect(commands.resume('proj-pass')).resolves.toEqual({ key: 'proj-pass', status: 'started' });
      await expect(commands.resume('proj-plain')).rejects.toMatchObject({
        response: { code: ERROR_CODES.RUN_BUSY, message: 'proj-plain is already running' },
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a start as already running by the code of the result, never by its text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-demand-'));
    const app = await seededBoot(root);
    try {
      const commands = app.get(RunCommandsService);

      expect(() => commands.demandStart('proj-1', { kind: 'started' })).not.toThrow();
      expect(() =>
        commands.demandStart('proj-1', { kind: 'refused', message: 'x', code: ERROR_CODES.RUN_BUSY }),
      ).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: ERROR_CODES.RUN_BUSY }) }));
      expect(() => commands.demandStart('proj-1', { kind: 'refused', message: 'proj-1 is already running' })).toThrow(
        BadRequestException,
      );
    } finally {
      await app.close();
    }
  });
});
