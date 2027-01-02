import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';

import { mkdir, mkdtemp } from 'fs/promises';

import { tmpdir } from 'os';

import { join } from 'path';

import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { CheckCommandRepository } from '../../history/commands/check-command.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import { writeRunState } from '../../history/run-state';

import { DocumentRepository } from '../../history/documents/document.repository';

import { VisitRepository } from '../../history/visits/visit.repository';

import { FLOW_PARTS } from './flow-parts';
import { RunQueriesService } from './run-queries.service';

import { loggedCall, save, visit } from '../../testing/runs.spec-helpers';
import { countLaunches, seededBoot, storeLaunch, storeReviewerVisit, storeRow } from '../runs-boot.spec-helpers';

/** An agent whose process ended: its decision is what its visit stores, which a test stores apart. */
const ended = { launched: true, ended: true };

/** The model an agent's visit names; a visit that names none is no agent visit and the board does not count it. */
const AGENT_MODEL = 'claude-opus-5-5';

describe('runs api', () => {
  it('builds the whole page as the build of every part', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 2));
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-whole-'));
    const app = await seededBoot(root);
    try {
      await save(app.get(RunRepository), 'proj-w1', 'commit', 'waiting');
      const queries = app.get(RunQueriesService);
      const everyPart = new Set(FLOW_PARTS);
      const built = await queries.flowParts('proj-w1', everyPart);
      expect(await queries.flow('proj-w1')).toEqual(built.values);
      expect((await queries.flowWithNotes('proj-w1')).notes).toEqual(built.notes);
      expect(built.notes).not.toBeNull();
      expect(built.values).not.toHaveProperty('conversation');
      expect(built.values).not.toHaveProperty('decisions');
      expect(built.values.brief).toEqual({ planned: false });
    } finally {
      now.mockRestore();
      await app.close();
    }
  });

  it('names the tasks a run waits for and keeps the words of a wait on main with none', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-tasks-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const waits = await save(runs, 'proj-d1', 'implement', 'waiting');
      writeRunState(waits, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'WAITS_FOR_MAIN', message: 'm' },
      });
      await storeRun(runs, waits);
      const queries = app.get(RunQueriesService);
      expect((await queries.flow('proj-d1')).sentence).toBe(
        'It waits for the main run to finish and goes on by itself.',
      );
      const ids: number[] = [];
      for (const slug of ['f1', 'f2']) {
        const task = await save(runs, `proj-${slug}`, 'implement', 'waiting');
        await runs.change(task.key, (row) => {
          row.taskId = slug;
        });
        ids.push(task.id);
      }
      await app.get(RunDependencyRepository).replace(waits.id, ids);
      const view = await queries.flow('proj-d1');
      expect(view.sentence).toContain('the tasks f1, f2 to merge');
      expect(view.dependsOn.map((chip) => chip.slug)).toEqual(['f1', 'f2']);
    } finally {
      await app.close();
    }
  });

  it('does not ask old questions on a later step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-later-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-6', 'commit', 'waiting');
      await documents.putDocument(run, 'questions', '- which limit\n');
      await visits.finishVisit(run, { ...visit('requirements', 'done'), model: AGENT_MODEL });
      const flow = await app.get(RunQueriesService).flow('proj-6');
      expect(flow.items).toEqual([]);
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'requirements')?.status).toBe(
        'done',
      );
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'requirements')?.attempts).toBe(
        0,
      );
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'prepare')?.attempts).toBe(0);
      await countLaunches(app, 'proj-6', 'requirements', 2);
      const recorded = await app.get(RunQueriesService).flow('proj-6');
      expect(
        recorded.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'requirements')?.attempts,
      ).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('shows a skipped pipeline when there was nowhere to push', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-skip-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-9', 'merge-request', 'waiting');
      await documents.putDocument(run, 'ci_skip', 'CI skipped: there is no origin to push.\n');
      await visits.finishVisit(run, visit('pipeline', 'skipped'));
      const flow = await app.get(RunQueriesService).flow('proj-9');
      expect(flow.currentStep).toBe('merge-request');
      expect(flow.sentence).toContain('CI skipped: there is no origin to push.');
      expect(flow.sentence).toContain('merge-request');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'pipeline')?.status).toBe(
        'skipped',
      );
    } finally {
      await app.close();
    }
  });

  it('shows a returned pipeline as failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-pipe-red-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-pipe-red', 'implement', 'waiting');
      await visits.finishVisit(run, visit('pipeline', 'returned'));
      const flow = await app.get(RunQueriesService).flow('proj-pipe-red');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'pipeline')?.status).toBe(
        'returned',
      );
    } finally {
      await app.close();
    }
  });

  it('shows a returned code review as failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-red-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-review-red', 'implement', 'waiting');
      await visits.finishVisit(run, {
        ...visit('code-review', 'returned'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'notes\ndecision: return\n' }],
      });
      const flow = await app.get(RunQueriesService).flow('proj-review-red');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'code-review')?.status).toBe(
        'returned',
      );
    } finally {
      await app.close();
    }
  });

  it('shows a returned checks step as returned, and a failed one as failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-checks-red-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const returned = await save(runs, 'proj-checks-red', 'implement', 'waiting');
      await visits.finishVisit(returned, visit('checks', 'returned'));
      const failed = await save(runs, 'proj-checks-failed', 'checks', 'failed');
      await visits.finishVisit(failed, visit('checks', 'failed'));
      const checks = async (key: string) =>
        (await app.get(RunQueriesService).flow(key)).phases
          .flatMap((phase) => phase.steps)
          .find((step) => step.name === 'checks')?.status;
      expect(await checks('proj-checks-red')).toBe('returned');
      expect(await checks('proj-checks-failed')).toBe('failed');
    } finally {
      await app.close();
    }
  });

  it('keeps a step sent back by checks at one running visit while its check is rerun', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-rerun-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-rerun', 'implement', 'running');
      await app.get(VisitRepository).finishVisit(run, { ...visit('implement', 'waiting'), model: AGENT_MODEL });
      await mkdir(join(root, 'data'), { recursive: true });
      await countLaunches(app, 'proj-rerun', 'implement', 1);
      await storeRow(app, run, 'implement', 'running');
      const runs = app.get(RunQueriesService);
      const detail = await runs.step('proj-rerun', 'implement');
      const chip = (await runs.flow('proj-rerun')).phases
        .flatMap((phase) => phase.steps)
        .find((step) => step.name === 'implement');
      expect(detail.visits.map((item) => item.status)).toEqual(['waiting', 'running']);
      expect(chip?.attempts).toBe(detail.visits.length);
    } finally {
      await app.close();
    }
  });

  it('shows a later green pipeline as done', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-pipe-green-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-pipe-green', 'done', 'done');
      await visits.finishVisit(run, visit('pipeline', 'waiting'));
      await visits.finishVisit(run, visit('pipeline', 'done'));
      const flow = await app.get(RunQueriesService).flow('proj-pipe-green');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'pipeline')?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('shows a pipeline rerun as running while the previous visit is waiting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-pipe-run-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-pipe-run', 'pipeline', 'running');
      await visits.finishVisit(run, visit('pipeline', 'waiting'));
      await storeRow(app, run, 'pipeline', 'running');
      const flow = await app.get(RunQueriesService).flow('proj-pipe-run');
      expect(flow.phases.flatMap((phase) => phase.steps).find((step) => step.name === 'pipeline')?.status).toBe(
        'running',
      );
    } finally {
      await app.close();
    }
  });

  it('shows the main state the run started on, and nothing for a run that has none', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-main-at-start-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const run = await save(runs, 'proj-main', 'implement', 'waiting');
      await save(runs, 'proj-plain', 'implement', 'waiting');
      await runs.change(run.key, (row) => {
        row.mainAtStart = [{ repository: 'web', state: 'red' }];
      });
      const queries = app.get(RunQueriesService);
      expect((await queries.flow('proj-main')).mainAtStart).toEqual([{ repository: 'web', state: 'red' }]);
      expect(await queries.flow('proj-plain')).not.toHaveProperty('mainAtStart');
    } finally {
      await app.close();
    }
  });

  it('shows the stored failure instead of the status word', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-error-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const run = await save(runs, 'proj-8', 'prepare', 'failed');
      await documents.putDocument(run, 'error', 'checkouts is empty\n');
      const view = await app.get(RunQueriesService).flow('proj-8');
      expect(view.failure).toEqual({ line: 'checkouts is empty', leftOut: 0 });
      expect(view.reason).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('shows a passed reviewer with its chart the same way as any other step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-chart-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runRepository, 'proj-28', 'commit', 'waiting');
      const now = new Date().toISOString();
      await visits.finishVisit(run, {
        ...visit('code-review-quality', 'returned'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'old\ndecision: return\n' }],
      });
      await visits.finishVisit(run, {
        ...visit('code-review-quality', 'done'),
        model: 'grok-4.7-high',
        mode: 'ask',
        tokensIn: 12,
        tokensOut: 3,
        samples: [{ sampledAt: now, cpuPercent: 40, rssBytes: 2048, source: 'agent' }],
        documents: [{ kind: 'review_quality', fileName: '', body: 'cleared\ndecision: ok\n' }],
        callIds: [
          await loggedCall(app.get(AgentCallRepository), {
            model: 'grok-4.7-high',
            startedAt: now,
            finishedAt: now,
            durationMs: 10,
            requestText: 'review',
            responseText: 'cleared\ndecision: ok\n',
            chatId: 'q',
          }),
        ],
      });
      const runs = app.get(RunQueriesService);
      const detail = await runs.step('proj-28', 'code-review-quality');
      expect(detail.visits.map((item) => [item.attempt, item.status, item.decision])).toEqual([
        [1, 'returned', 'decision: return'],
        [2, 'done', 'decision: ok'],
      ]);
      expect(detail.visits[1]?.samples).toEqual([{ at: now, cpu: 40, memory: 2048, source: 'agent' }]);
      expect(detail.visits[1]?.exchanges).toEqual([{ id: expect.any(Number), model: 'grok-4.7-high', durationMs: 10 }]);
      const chips = (await runs.flow('proj-28')).phases.find((phase) => phase.phase === 'code-review')?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-quality')?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('shows a later pass over an earlier return, with that round chart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-second-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runRepository, 'proj-30', 'code-review', 'waiting');
      const now = new Date().toISOString();
      await visits.finishVisit(run, {
        ...visit('code-review', 'returned'),
        samples: [{ sampledAt: now, cpuPercent: 40, rssBytes: 2048, source: 'agent' }],
        documents: [{ kind: 'review_requirements', fileName: '', body: 'old\ndecision: return\n' }],
      });
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        samples: [{ sampledAt: now, cpuPercent: 40, rssBytes: 2048, source: 'agent' }],
        documents: [
          { kind: 'review_requirements', fileName: '', body: 'cleared\ndecision: ok\n' },
          {
            kind: 'review_requirements_result',
            fileName: '',
            body: JSON.stringify({ decision: 'ok', review: 'notes', summary: [] }),
          },
        ],
      });
      const runs = app.get(RunQueriesService);
      const detail = await runs.step('proj-30', 'code-review-requirements');
      expect(detail.visits.at(-1)?.status).toBe('done');
      expect(detail.visits.at(-1)?.decision).toBe('decision: ok');
      expect(detail.visits.at(-1)?.samples).toEqual([{ at: now, cpu: 40, memory: 2048, source: 'agent' }]);
      await storeRow(app, run, 'code-review-requirements', 'done');
      const chips = (await runs.flow('proj-30')).phases.find((phase) => phase.phase === 'code-review')?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-requirements')?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('shows why implement returned on the latest visit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-return-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-21', 'implement', 'waiting');
      await visits.finishVisit(run, visit('implement', 'done'));
      await documents.putDocument(run, 'review_quality', 'use theme.alpha\ndecision: return\n');
      const step = await app.get(RunQueriesService).step('proj-21', 'implement');
      expect(
        step.visits.at(-1)?.documents.some((item) => item.kind === 'return' && item.body.includes('use theme.alpha')),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('shows one code reviewer running and leaves the report until the end', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-reviewers-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-20', 'code-review', 'running');
      await storeLaunch(app, run, 'code-review-code', { ...ended, said: ['look'] });
      await storeReviewerVisit(app, 'proj-20', 'code-review-code', 'ok');
      await storeLaunch(app, run, 'code-review-behavior', { launched: true, said: ['still'] });
      await storeRow(app, run, 'code-review-requirements', 'preparing');
      await storeRow(app, run, 'code-review', 'waiting');
      const runs = app.get(RunQueriesService);
      const flow = await runs.flow('proj-20');
      const chips = flow.phases.find((phase) => phase.phase === 'code-review')?.steps ?? [];
      expect(chips.map((step) => step.name)).toEqual([
        'code-review-requirements',
        'code-review-code',
        'code-review-behavior',
        'code-review',
      ]);
      expect(chips.find((step) => step.name === 'code-review-requirements')?.status).toBe('preparing');
      expect(chips.find((step) => step.name === 'code-review-code')?.status).toBe('done');
      expect(chips.find((step) => step.name === 'code-review-behavior')?.status).toBe('running');
      expect(chips.find((step) => step.name === 'code-review')?.status).toBe('waiting');
      const code = await runs.step('proj-20', 'code-review-code');
      expect(code.visits.at(-1)?.status).toBe('done');
      // A running step's answer carries no transcript: the paged transcript reads what the reviewer said.
      expect(code.visits.at(-1)?.documents.some((item) => item.body.includes('look'))).toBe(false);
      const behavior = await runs.step('proj-20', 'code-review-behavior');
      expect(behavior.visits.at(-1)?.status).toBe('running');
    } finally {
      await app.close();
    }
  });

  it('shows the log sums as the run spend and gives an open reviewer the rows of its own step in the attempt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-spend-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-21', 'code-review', 'running');
      await storeLaunch(app, run, 'code-review-security', { launched: true, said: ['still'] });
      const calls = app.get(AgentCallRepository);
      const attemptId = run.activeAttempt!;
      await seedCall(calls, {
        runKey: run.key,
        step: 'code-review-security',
        attemptId,
        usd: 0.5,
        input: 10,
        cacheRead: 90,
        output: 5,
      });
      await seedCall(calls, { runKey: run.key, step: 'code-review-security', attemptId, usd: 0.25, output: 5 });
      await seedCall(calls, { runKey: run.key, step: 'code-review-quality', attemptId, usd: 3, output: 700 });
      await seedCall(calls, { runKey: run.key, step: 'implement', usd: 1, output: 40, statId: 77 });
      const queries = app.get(RunQueriesService);

      const { metrics } = await queries.flow('proj-21');
      const security = (await queries.step('proj-21', 'code-review-security')).visits.at(-1);

      expect(metrics).toMatchObject({ usd: 4.75, tokens: 850 });
      expect(security).toMatchObject({ status: 'running', usd: 0.75, tokensIn: 100, tokensOut: 10 });
    } finally {
      await app.close();
    }
  });

  it("shows a finished reviewer the cost of the log rows linked to its visit, and not another reviewer's", async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-done-spend-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-22', 'commit', 'waiting');
      await app.get(VisitRepository).finishVisit(run, {
        ...visit('code-review', 'done'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'cleared\ndecision: ok\n' }],
      });
      const [stat] = await app.get(VisitRepository).listStats(run.id);
      const calls = app.get(AgentCallRepository);
      await seedCall(calls, {
        runKey: run.key,
        step: 'code-review-quality',
        statId: stat.id,
        usd: 0.5,
        input: 10,
        output: 5,
      });
      await seedCall(calls, {
        runKey: run.key,
        step: 'code-review-quality',
        statId: stat.id,
        usd: 0.25,
        cacheRead: 90,
        output: 5,
      });
      await seedCall(calls, { runKey: run.key, step: 'code-review-security', statId: stat.id, usd: 4, output: 700 });

      const quality = (await app.get(RunQueriesService).step('proj-22', 'code-review-quality')).visits.at(-1);

      expect(quality).toMatchObject({ status: 'done', usd: 0.75, tokensIn: 100, tokensOut: 10 });
    } finally {
      await app.close();
    }
  });

  it('shows a reviewer that has not launched as preparing with no visit while another has launched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-starting-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-32', 'code-review', 'running');
      await storeRow(app, run, 'code-review', 'waiting');
      await storeRow(app, run, 'code-review-requirements', 'preparing');
      await storeLaunch(app, run, 'code-review-behavior', { launched: true, said: ['still'] });
      const runs = app.get(RunQueriesService);
      const chips = (await runs.flow('proj-32')).phases.find((phase) => phase.phase === 'code-review')?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-requirements')?.status).toBe('preparing');
      expect(chips.find((step) => step.name === 'code-review-requirements')?.attempts).toBe(0);
      expect(chips.find((step) => step.name === 'code-review')?.status).toBe('waiting');
      expect(chips.find((step) => step.name === 'code-review-behavior')?.status).toBe('running');
      const requirements = await runs.step('proj-32', 'code-review-requirements');
      expect(requirements.visits).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('shows the report running once it launched, with angles stored', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-report-starting-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const ok = await save(runRepository, 'proj-33', 'code-review', 'running');
      await storeLaunch(app, ok, 'code-review-report', { launched: true });
      await storeRow(app, ok, 'code-review', 'running');
      await visits.finishVisit(ok, {
        ...visit('code-review', 'done'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'notes\ndecision: ok\n' }],
      });
      await storeRow(app, ok, 'code-review', 'running');
      const returned = await save(runRepository, 'proj-34', 'code-review', 'running');
      await storeLaunch(app, returned, 'code-review-report', { launched: true });
      await visits.finishVisit(returned, {
        ...visit('code-review', 'returned'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'notes\ndecision: return\n' }],
      });
      await storeRow(app, returned, 'code-review', 'running');
      const runs = app.get(RunQueriesService);
      const chip = async (key: string) =>
        (await runs.flow(key)).phases
          .find((phase) => phase.phase === 'code-review')
          ?.steps.find((step) => step.name === 'code-review');
      expect((await chip('proj-33'))?.status).toBe('running');
      expect((await chip('proj-34'))?.status).toBe('running');
      await storeLaunch(app, ok, 'code-review-report', { said: ['working'] });
      expect((await chip('proj-33'))?.status).toBe('running');
    } finally {
      await app.close();
    }
  });

  it('keeps a finished reviewer chart from the retained samples while code-review runs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-live-chart-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-31', 'code-review', 'running');
      await storeLaunch(app, run, 'code-review-quality', ended);
      const now = new Date().toISOString();
      await storeReviewerVisit(app, 'proj-31', 'code-review-quality', 'ok', [
        { sampledAt: now, cpuPercent: 40, rssBytes: 2048, source: 'agent' },
      ]);
      const quality = await app.get(RunQueriesService).step('proj-31', 'code-review-quality');
      expect(quality.visits.at(-1)?.status).toBe('done');
      expect(quality.visits.at(-1)?.samples).toEqual([{ at: now, cpu: 40, memory: 2048, source: 'agent' }]);
    } finally {
      await app.close();
    }
  });

  it('keeps passed reviewers green when code-review failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-fail-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-22', 'code-review', 'failed');
      await storeLaunch(app, run, 'code-review-code', ended);
      await storeReviewerVisit(app, 'proj-22', 'code-review-code', 'ok');
      await storeLaunch(app, run, 'code-review-behavior', { ...ended, said: ['nope'] });
      await storeReviewerVisit(app, 'proj-22', 'code-review-behavior', null);
      const chips =
        (await app.get(RunQueriesService).flow('proj-22')).phases.find((phase) => phase.phase === 'code-review')
          ?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-requirements')?.status).toBe('idle');
      expect(chips.find((step) => step.name === 'code-review-code')?.status).toBe('done');
      expect(chips.find((step) => step.name === 'code-review-behavior')?.status).toBe('failed');
    } finally {
      await app.close();
    }
  });

  it('does not count a recover visit on a reviewer that did not run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-attempts-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-25', 'code-review', 'waiting');
      await mkdir(join(root, 'data'), { recursive: true });
      await countLaunches(app, 'proj-25', 'code-review-quality', 1);
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        documents: [{ kind: 'review_quality', fileName: '', body: 'notes\ndecision: ok\n' }],
      });
      await visits.finishVisit(run, { ...visit('code-review', 'waiting'), documents: [] });
      const chips =
        (await app.get(RunQueriesService).flow('proj-25')).phases.find((phase) => phase.phase === 'code-review')
          ?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-quality')?.attempts).toBe(1);
      const quality = await app.get(RunQueriesService).step('proj-25', 'code-review-quality');
      expect(quality.visits).toHaveLength(1);
      expect(quality.visits[0]?.status).toBe('done');
      expect(quality.visits[0]?.attempt).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('keeps a later ok round green when the report repeats an earlier return', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-report-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-27', 'commit', 'failed');
      const angles = ['requirements', 'quality', 'regressions', 'security', 'performance'];
      await visits.finishVisit(run, {
        ...visit('code-review', 'returned'),
        documents: [
          ...angles.map((name) => ({
            kind: `review_${name}`,
            fileName: '',
            body: `old\ndecision: ${name === 'security' ? 'ok' : 'return'}\n`,
          })),
          { kind: 'review_report', fileName: '', body: 'The five reviews together are a return.\n' },
        ],
      });
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        documents: [
          ...angles.map((name) => ({ kind: `review_${name}`, fileName: '', body: `cleared\ndecision: ok\n` })),
          { kind: 'review_report', fileName: '', body: 'Four of the five angles return.\n\ndecision: return\n' },
        ],
      });
      const detail = await app.get(RunQueriesService).step('proj-27', 'code-review');
      expect(detail.visits.map((item) => [item.attempt, item.status, item.decision])).toEqual([
        [1, 'returned', 'decision: return'],
        [2, 'done', 'decision: ok'],
      ]);
      for (const name of angles) {
        await storeRow(app, run, `code-review-${name}`, 'done');
      }
      const chips =
        (await app.get(RunQueriesService).flow('proj-27')).phases.find((phase) => phase.phase === 'code-review')
          ?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review')?.status).toBe('done');
      expect(chips.find((step) => step.name === 'code-review-quality')?.status).toBe('done');
    } finally {
      await app.close();
    }
  });

  it('shows the checks step with its commands, one chart line per source and the return edge', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-checks-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const run = await save(runRepository, 'proj-chk', 'implement', 'waiting');
      run.attemptsChecks = 1;
      await storeRun(runRepository, run);
      const now = new Date().toISOString();
      const stat = await app.get(VisitRepository).finishVisit(run, {
        ...visit('checks', 'waiting'),
        samples: [
          { sampledAt: now, cpuPercent: 10, rssBytes: 100, source: '0' },
          { sampledAt: now, cpuPercent: 20, rssBytes: 200, source: '1' },
        ],
      });
      stat.attemptId = 'att-1';
      await app.get(VisitRepository).saveStat(stat);
      const commands = app.get(CheckCommandRepository);
      const first = await commands.add({
        runId: run.id,
        attemptId: 'att-1',
        repo: 'api',
        command: 'npm test',
        commandIndex: 0,
      });
      await commands.save({ ...first, status: 'passed', exitCode: 0 });
      await commands.add({ runId: run.id, attemptId: 'att-1', repo: 'api', command: 'npm run lint', commandIndex: 1 });
      const runs = app.get(RunQueriesService);
      const detail = await runs.step('proj-chk', 'checks');
      expect(detail.commands?.map((item) => [item.index, item.command, item.status, item.exitCode])).toEqual([
        [0, 'npm test', 'passed', 0],
        [1, 'npm run lint', 'waiting', null],
      ]);
      expect(detail.visits[0]?.samples.map((sample) => sample.source)).toEqual(['0', '1']);
      const flow = await runs.flow('proj-chk');
      expect(flow.returns).toEqual([{ counter: 'checks', count: 1, from: 'checks', to: 'implement' }]);
      expect(flow.metrics.attemptsChecks).toBe(1);
      expect(flow.phases.map((phase) => phase.phase)).toEqual([
        'planning',
        'implementation',
        'checks',
        'code-review',
        'ci',
      ]);
    } finally {
      await app.close();
    }
  });

  it('keeps a checks visit that reruns a failed command after the agent ended as one running visit with its own rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-checks-rerun-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const run = await save(runRepository, 'proj-chk-rerun', 'checks', 'running');
      run.activeAttempt = 'att-2';
      await storeRun(runRepository, run);
      const stat = await app.get(VisitRepository).finishVisit(run, visit('checks', 'waiting'));
      stat.attemptId = 'att-1';
      await app.get(VisitRepository).saveStat(stat);
      const commands = app.get(CheckCommandRepository);
      const failed = await commands.add({
        runId: run.id,
        attemptId: 'att-1',
        repo: 'api',
        command: 'npm test',
        commandIndex: 0,
      });
      await commands.save({ ...failed, status: 'failed', exitCode: 1 });
      await commands.add({ runId: run.id, attemptId: 'att-2', repo: 'api', command: 'npm test', commandIndex: 0 });
      await storeRow(app, run, 'checks', 'running');
      const detail = await app.get(RunQueriesService).step('proj-chk-rerun', 'checks');
      expect(detail.visits.map((item) => [item.attemptId, item.status])).toEqual([
        ['att-1', 'waiting'],
        ['att-2', 'running'],
      ]);
      expect(detail.commands?.map((item) => [item.attempt, item.status])).toEqual([
        ['att-1', 'failed'],
        ['att-2', 'waiting'],
      ]);
    } finally {
      await app.close();
    }
  });

  it('still shows the checks document a run stored under its implement visit before the checks step', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-old-checks-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-old', 'code-review', 'waiting');
      await app.get(VisitRepository).finishVisit(run, {
        ...visit('implement', 'done'),
        documents: [{ kind: 'checks', fileName: '', body: '{"repo":"api","command":"npm test","exitCode":0}' }],
      });
      const detail = await app.get(RunQueriesService).step('proj-old', 'implement');
      expect(detail.visits[0]?.documents.map((item) => item.kind)).toContain('checks');
    } finally {
      await app.close();
    }
  });
  it('carries the report of the code-review step rendered live, and none without the parts of the new report', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-report-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-report', 'code-review', 'waiting');
      const queries = app.get(RunQueriesService);
      expect((await queries.step('proj-report', 'code-review')).report).toBeUndefined();
      const documents = app.get(DocumentRepository);
      await documents.putDocument(run, 'review_report_result', '{"whatChanged":"a","codeReview":"b"}');
      expect((await queries.step('proj-report', 'code-review')).report).toBeUndefined();
      const notes = { requirements: 'a', quality: 'b', regressions: 'c', security: 'd', performance: 'e' };
      const parts = { line: 'The field ships.', done: ['x'], worthALook: [], notes, risk: 'low', riskReason: 'small' };
      await documents.putDocument(run, 'review_report_result', JSON.stringify(parts));
      const detail = await queries.step('proj-report', 'code-review');
      expect(detail.report).toContain('> The field ships.');
      expect((await queries.step('proj-report', 'implement')).report).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
