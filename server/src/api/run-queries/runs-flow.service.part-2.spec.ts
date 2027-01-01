import 'reflect-metadata';
import { storeRun } from '../../testing/store-run.spec-helpers';

import { mkdtemp } from 'fs/promises';

import { tmpdir } from 'os';

import { join } from 'path';

import { RunRepository } from '../../history/runs/run.repository';

import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { VisitRepository } from '../../history/visits/visit.repository';

import { DocumentRepository } from '../../history/documents/document.repository';
import { RunQueriesService } from './run-queries.service';

import { loggedCall, save, visit } from '../../testing/runs.spec-helpers';
import { countLaunches, seededBoot, storeLaunch, storeReviewerVisit, storeRow } from '../runs-boot.spec-helpers';

/** An agent whose process ended: its decision is what its visit stores, which a test stores apart. */
const ended = { launched: true, ended: true };

describe('runs api', () => {
  it('gives the page of a planned run only whether it is planned, and the page of an epic no decisions', async () => {
    const app = await seededBoot(await mkdtemp(join(tmpdir(), 'swarmloop-runs-trim-')));
    try {
      const runs = app.get(RunRepository);
      const queries = app.get(RunQueriesService);
      const planned = await save(runs, 'proj-t1', 'plan', 'waiting');
      planned.state = 'waiting';
      planned.stateReason = JSON.stringify({ code: 'NOT_STARTED', message: 'Waits', on: 'backlog' });
      await storeRun(runs, planned);
      const epic = await save(runs, 'proj-t2', 'implement', 'running');
      const documents = app.get(DocumentRepository);
      await documents.putDocument(
        epic,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = { id: 'a', title: 'A', description: '', depends: [], files: [], proof: '', status: 'running' };
      await documents.putDocument(epic, 'subtasks', JSON.stringify([task]));
      await documents.putDocument(epic, 'contract', 'decisions:\n- subtask a: store UTC\n');

      const page = await queries.flow('proj-t1');
      expect(page.brief).toEqual({ planned: true });
      expect(page).not.toHaveProperty('conversation');
      const split = await queries.flow('proj-t2');
      expect(split.tasks).toHaveLength(1);
      expect(split).not.toHaveProperty('decisions');
      expect((await queries.brief('proj-t2')).decisions).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('numbers a reviewer by its own visits, not the shared code-review round', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-numbers-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-26', 'code-review', 'running');
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        documents: [{ kind: 'review_performance', fileName: '', body: 'notes\ndecision: ok\n' }],
      });
      await visits.finishVisit(run, { ...visit('code-review', 'waiting'), documents: [] });
      await visits.finishVisit(run, { ...visit('code-review', 'waiting'), documents: [] });
      await visits.finishVisit(run, { ...visit('code-review', 'waiting'), documents: [] });
      await storeLaunch(app, run, 'code-review-performance', { launched: true });
      const chips =
        (await app.get(RunQueriesService).flow('proj-26')).phases.find((phase) => phase.phase === 'code-review')
          ?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-performance')?.attempts).toBe(2);
      const performance = await app.get(RunQueriesService).step('proj-26', 'code-review-performance');
      expect(performance.visits.map((item) => item.attempt)).toEqual([1, 2]);
    } finally {
      await app.close();
    }
  });

  it('keeps a first running visit at attempt 1 when the launch record is ahead', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-first-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const run = await save(runRepository, 'proj-32', 'code-review', 'running');
      await storeRow(app, run, 'code-review', 'waiting');
      await storeLaunch(app, run, 'code-review-behavior', { launched: true, said: ['thinking'] });
      await countLaunches(app, 'proj-32', 'code-review-behavior', 2);
      await storeLaunch(app, run, 'code-review-code', { launched: true, said: ['thinking'] });
      await countLaunches(app, 'proj-32', 'code-review-code', 2);
      const runs = app.get(RunQueriesService);
      const chips = (await runs.flow('proj-32')).phases.flatMap((phase) => phase.steps);
      expect(chips.find((step) => step.name === 'code-review-behavior')?.attempts).toBe(1);
      expect(chips.find((step) => step.name === 'code-review-behavior')?.status).toBe('running');
      expect(chips.find((step) => step.name === 'code-review-code')?.attempts).toBe(1);
      expect(chips.find((step) => step.name === 'code-review')?.attempts).toBe(0);
      const behavior = await runs.step('proj-32', 'code-review-behavior');
      expect(behavior.visits.map((item) => item.attempt)).toEqual([1]);
      await storeLaunch(app, run, 'code-review-report', { launched: true, said: ['thinking'] });
      await storeRow(app, run, 'code-review', 'running');
      await countLaunches(app, 'proj-32', 'code-review-report', 2);
      const reporting = (await runs.flow('proj-32')).phases.flatMap((phase) => phase.steps);
      expect(reporting.find((step) => step.name === 'code-review')?.attempts).toBe(1);
      expect(reporting.find((step) => step.name === 'code-review')?.status).toBe('running');
      await save(runRepository, 'proj-33', 'research', 'running');
      await countLaunches(app, 'proj-33', 'research', 2);
      const researchChips = (await runs.flow('proj-33')).phases.flatMap((phase) => phase.steps);
      expect(researchChips.find((step) => step.name === 'research')?.attempts).toBe(1);
      const research = await runs.step('proj-33', 'research');
      expect(research.visits.map((item) => item.attempt)).toEqual([1]);
    } finally {
      await app.close();
    }
  });

  it('counts a reviewer that continued after the time kill', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-relaunched-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-29', 'code-review', 'running');
      await storeRow(app, run, 'code-review', 'waiting');
      const requirements = 'code-review-requirements';
      await storeLaunch(app, run, requirements, { launched: true, said: ['thinking', 'finishing the review'] });
      await countLaunches(app, 'proj-29', 'research', 1);
      const steps = (await app.get(RunQueriesService).flow('proj-29')).phases.flatMap((phase) => phase.steps);
      expect(steps.find((step) => step.name === 'code-review-requirements')?.attempts).toBe(1);
      expect(steps.find((step) => step.name === 'code-review-requirements')?.status).toBe('running');
      const detail = await app.get(RunQueriesService).step('proj-29', 'code-review-requirements');
      expect(detail.visits.at(-1)?.status).toBe('running');
      expect(detail.visits.map((item) => item.attempt)).toEqual([1]);
      await storeLaunch(app, run, requirements, { ended: true });
      await countLaunches(app, 'proj-29', 'code-review-requirements', 2);
      const killed = (await app.get(RunQueriesService).flow('proj-29')).phases.flatMap((phase) => phase.steps);
      expect(killed.find((step) => step.name === 'code-review-requirements')?.attempts).toBe(1);
      expect(killed.find((step) => step.name === 'code-review-requirements')?.status).toBe('running');
      await storeLaunch(app, run, requirements, { relaunched: true });
      const again = (await app.get(RunQueriesService).flow('proj-29')).phases.flatMap((phase) => phase.steps);
      expect(again.find((step) => step.name === 'code-review-requirements')?.status).toBe('running');
      await storeLaunch(app, run, requirements, { ended: true });
      await storeReviewerVisit(app, 'proj-29', requirements, 'ok');
      await countLaunches(app, 'proj-29', 'code-review-requirements', 3);
      const decided = (await app.get(RunQueriesService).flow('proj-29')).phases.flatMap((phase) => phase.steps);
      expect(decided.find((step) => step.name === 'code-review-requirements')?.attempts).toBe(1);
      expect(decided.find((step) => step.name === 'code-review-requirements')?.status).toBe('done');
      expect(steps.find((step) => step.name === 'research')?.attempts).toBe(0);
      expect(steps.find((step) => step.name === 'prepare')?.attempts).toBe(0);
      expect(steps.find((step) => step.name === 'code-review')?.attempts).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('shows each reviewer its own visit while the code-review round is running', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-round-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runRepository, 'proj-round', 'code-review', 'running');
      const round1 = '2026-10-28T10:00:00.000Z';
      const round2 = '2026-10-28T11:00:00.000Z';
      run.stepStartedAt = round1;
      await storeRun(runRepository, run);
      const stored = [
        ['requirements', 'ok', 'done'],
        ['quality', 'return', 'returned'],
        ['regressions', 'ok', 'done'],
        ['security', 'return', 'returned'],
        ['performance', 'ok', 'done'],
      ] as const;
      for (const [name, decision, status] of stored) {
        await visits.finishVisit(run, {
          ...visit(`code-review-${name}`, status),
          documents: [{ kind: `review_${name}`, fileName: '', body: `round 1\ndecision: ${decision}\n` }],
        });
      }
      run.stepStartedAt = round2;
      await storeRun(runRepository, run);
      // Round 2 stores its events under the run's new attempt. Quality and security have stored nothing in it yet.
      await storeLaunch(app, run, 'code-review-requirements', ended);
      await storeReviewerVisit(app, 'proj-round', 'code-review-requirements', 'ok');
      await storeLaunch(app, run, 'code-review-regressions', { launched: true, said: ['thinking'] });
      await storeLaunch(app, run, 'code-review-performance', ended);
      await storeReviewerVisit(app, 'proj-round', 'code-review-performance', 'return');
      const runs = app.get(RunQueriesService);
      const chips = async () =>
        (await runs.flow('proj-round')).phases.find((phase) => phase.phase === 'code-review')?.steps ?? [];
      await storeRow(app, run, 'code-review-quality', 'preparing');
      await storeRow(app, run, 'code-review-security', 'preparing');
      const running = await chips();
      const at = (steps: { name: string; status: string; attempts: number }[], name: string) =>
        steps.find((step) => step.name === name);
      expect(at(running, 'code-review-requirements')?.attempts).toBe(2);
      expect(at(running, 'code-review-requirements')?.status).toBe('done');
      expect(at(running, 'code-review-regressions')?.attempts).toBe(2);
      expect(at(running, 'code-review-regressions')?.status).toBe('running');
      expect(at(running, 'code-review-performance')?.attempts).toBe(2);
      expect(at(running, 'code-review-performance')?.status).toBe('returned');
      expect(at(running, 'code-review-quality')?.attempts).toBe(1);
      expect(at(running, 'code-review-quality')?.status).toBe('preparing');
      expect(at(running, 'code-review-security')?.attempts).toBe(1);
      expect(at(running, 'code-review-security')?.status).toBe('preparing');

      run.status = 'waiting';
      await storeRun(runRepository, run);
      await storeRow(app, run, 'code-review', 'returned');
      const held = await chips();
      expect(at(held, 'code-review-requirements')?.attempts).toBe(2);
      expect(at(held, 'code-review-requirements')?.status).toBe('done');
      expect(at(held, 'code-review-quality')?.attempts).toBe(1);
      expect(at(held, 'code-review-quality')?.status).toBe('returned');
      expect(at(held, 'code-review-regressions')?.attempts).toBe(1);
      expect(at(held, 'code-review-regressions')?.status).toBe('done');
      expect(at(held, 'code-review-security')?.attempts).toBe(1);
      expect(at(held, 'code-review-security')?.status).toBe('returned');
      expect(at(held, 'code-review-performance')?.attempts).toBe(2);
      expect(at(held, 'code-review-performance')?.status).toBe('returned');
      expect(at(held, 'code-review')?.status).toBe('returned');

      run.status = 'running';
      run.currentStep = 'code-review';
      run.stepStartedAt = round2;
      await storeRun(runRepository, run);
      // Requirements and performance stored their round 2 visits as they ended; the others store theirs now.
      const next = [
        ['quality', 'ok', 'done'],
        ['regressions', 'return', 'returned'],
        ['security', 'ok', 'done'],
      ] as const;
      for (const [name, decision, status] of next) {
        await visits.finishVisit(run, {
          ...visit(`code-review-${name}`, status),
          documents: [{ kind: `review_${name}`, fileName: '', body: `round 2\ndecision: ${decision}\n` }],
        });
      }
      await storeLaunch(app, run, 'code-review-report', { launched: true, said: ['thinking'] });
      const saved = await chips();
      expect(at(saved, 'code-review-requirements')?.attempts).toBe(2);
      expect(at(saved, 'code-review-requirements')?.status).toBe('done');
      expect(at(saved, 'code-review-quality')?.attempts).toBe(2);
      expect(at(saved, 'code-review-quality')?.status).toBe('done');
      expect(at(saved, 'code-review-regressions')?.attempts).toBe(2);
      expect(at(saved, 'code-review-regressions')?.status).toBe('returned');
      expect(at(saved, 'code-review-security')?.attempts).toBe(2);
      expect(at(saved, 'code-review-security')?.status).toBe('done');
      expect(at(saved, 'code-review-performance')?.attempts).toBe(2);
      expect(at(saved, 'code-review-performance')?.status).toBe('returned');
    } finally {
      await app.close();
    }
  });

  it('keeps a time-kill relaunch on the same reviewer visit in the open round', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-kill-'));
    const app = await seededBoot(root);
    try {
      const runRepository = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runRepository, 'proj-kill', 'code-review', 'running');
      run.stepStartedAt = '2026-10-28T10:00:00.000Z';
      await storeRun(runRepository, run);
      await visits.finishVisit(run, {
        ...visit('code-review-requirements', 'done'),
        documents: [{ kind: 'review_requirements', fileName: '', body: 'round 1\ndecision: ok\n' }],
      });
      run.stepStartedAt = '2026-10-28T11:00:00.000Z';
      await storeRun(runRepository, run);
      const requirements = 'code-review-requirements';
      await storeLaunch(app, run, requirements, { launched: true, said: ['thinking'], ended: true });
      const runs = app.get(RunQueriesService);
      const chip = async () =>
        (await runs.flow('proj-kill')).phases
          .flatMap((phase) => phase.steps)
          .find((step) => step.name === 'code-review-requirements');
      expect((await chip())?.attempts).toBe(2);
      expect((await chip())?.status).toBe('running');
      await storeLaunch(app, run, requirements, { relaunched: true });
      expect((await chip())?.attempts).toBe(2);
      expect((await chip())?.status).toBe('running');
    } finally {
      await app.close();
    }
  });

  it('shows a return as waiting, not done', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-return-'));
    const app = await seededBoot(root);
    try {
      const run = await save(app.get(RunRepository), 'proj-23', 'code-review', 'failed');
      await storeLaunch(app, run, 'code-review-code', ended);
      await storeReviewerVisit(app, 'proj-23', 'code-review-code', 'return');
      const chips =
        (await app.get(RunQueriesService).flow('proj-23')).phases.find((phase) => phase.phase === 'code-review')
          ?.steps ?? [];
      expect(chips.find((step) => step.name === 'code-review-code')?.status).toBe('returned');
    } finally {
      await app.close();
    }
  });

  it('does not paste the step error onto a reviewer that already decided', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-review-error-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await save(runs, 'proj-24', 'code-review', 'failed');
      await visits.finishVisit(run, {
        ...visit('code-review', 'failed'),
        documents: [
          { kind: 'review_quality', fileName: '', body: 'notes\ndecision: return\n' },
          { kind: 'error', fileName: '', body: 'decision is missing\n' },
        ],
      });
      const bodies =
        (await app.get(RunQueriesService).step('proj-24', 'code-review-quality')).visits
          .at(-1)
          ?.documents.map((item) => item.body)
          .join('\n') ?? '';
      expect(bodies).toContain('decision: return');
      expect(bodies).not.toContain('decision is missing');
    } finally {
      await app.close();
    }
  });

  it('shows the same code-review wall time in the menu and the run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-duration-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await runs.begin('proj-duration', 'implement');
      run.stepStartedAt = '2026-10-28T10:00:00.000Z';
      await visits.finishVisit(run, { ...visit('implement', 'done'), durationMs: 1_000 });
      run.stepStartedAt = '2026-10-28T10:01:00.000Z';
      await visits.finishVisit(run, { ...visit('code-review-quality', 'done'), durationMs: 8_000 });
      await visits.finishVisit(run, { ...visit('code-review-security', 'done'), durationMs: 3_000 });
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        durationMs: 11_000,
        callIds: [
          await loggedCall(app.get(AgentCallRepository), {
            model: 'grok-4.7-high',
            startedAt: '2026-10-28T10:01:09.000Z',
            finishedAt: '2026-10-28T10:01:11.000Z',
            durationMs: 2_000,
            requestText: 'Write the report',
            responseText: 'summary',
          }),
        ],
      });
      run.status = 'done';
      run.currentStep = 'done';
      run.ownerPid = null;
      run.stepStartedAt = null;
      await storeRun(runs, run);
      const short = await runs.begin('proj-duration-short', 'code-review');
      short.stepStartedAt = '2026-10-28T11:00:00.000Z';
      await visits.finishVisit(short, { ...visit('code-review-quality', 'done'), durationMs: 8_000 });
      await visits.finishVisit(short, {
        ...visit('code-review', 'done'),
        durationMs: 1_000,
        callIds: [
          await loggedCall(app.get(AgentCallRepository), {
            model: 'grok-4.7-high',
            startedAt: '2026-10-28T11:00:08.000Z',
            finishedAt: '2026-10-28T11:00:10.000Z',
            durationMs: 2_000,
            requestText: 'Write the report',
            responseText: 'summary',
          }),
        ],
      });
      short.status = 'done';
      short.currentStep = 'done';
      short.ownerPid = null;
      short.stepStartedAt = null;
      await storeRun(runs, short);
      const listed = await app.get(RunQueriesService).list({ part: 'all', q: '' });
      const flow = await app.get(RunQueriesService).flow('proj-duration');
      const shortFlow = await app.get(RunQueriesService).flow('proj-duration-short');
      expect(listed.runs.find((item) => item.key === 'proj-duration')?.durationMs).toBe(12_000);
      expect(flow.metrics.durationMs).toBe(12_000);
      expect(listed.runs.find((item) => item.key === 'proj-duration-short')?.durationMs).toBe(10_000);
      expect(shortFlow.metrics.durationMs).toBe(10_000);
    } finally {
      await app.close();
    }
  });

  it('keeps each code-review loop separate in the menu and the run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-loop-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const run = await runs.begin('proj-loop', 'code-review');
      run.stepStartedAt = null;
      const report = async (startedAt: string, finishedAt: string, durationMs: number) => [
        await loggedCall(app.get(AgentCallRepository), {
          model: 'grok-4.7-high',
          startedAt,
          finishedAt,
          durationMs,
          requestText: 'Write the report',
          responseText: 'summary',
        }),
      ];
      await visits.finishVisit(run, {
        ...visit('code-review-quality', 'done'),
        durationMs: 3_000,
        startedAt: '2026-10-28T10:00:01.000Z',
        finishedAt: '2026-10-28T10:00:04.000Z',
      });
      await visits.finishVisit(run, {
        ...visit('code-review', 'waiting'),
        durationMs: 5_000,
        startedAt: '2026-10-28T10:00:00.000Z',
        finishedAt: '2026-10-28T10:00:05.000Z',
        callIds: await report('2026-10-28T10:00:04.000Z', '2026-10-28T10:00:05.000Z', 1_000),
      });
      await visits.finishVisit(run, {
        ...visit('implement', 'done'),
        durationMs: 4_000,
        startedAt: '2026-10-28T10:10:00.000Z',
        finishedAt: '2026-10-28T10:10:04.000Z',
      });
      await visits.finishVisit(run, {
        ...visit('code-review-quality', 'done'),
        durationMs: 4_000,
        startedAt: '2026-10-28T10:20:01.000Z',
        finishedAt: '2026-10-28T10:20:05.000Z',
      });
      await visits.finishVisit(run, {
        ...visit('code-review-security', 'done'),
        durationMs: 9_000,
        startedAt: '2026-10-28T10:20:01.000Z',
        finishedAt: '2026-10-28T10:20:10.000Z',
      });
      await visits.finishVisit(run, {
        ...visit('code-review', 'done'),
        durationMs: 12_000,
        startedAt: '2026-10-28T10:20:00.000Z',
        finishedAt: '2026-10-28T10:20:12.000Z',
        callIds: await report('2026-10-28T10:20:10.000Z', '2026-10-28T10:20:12.000Z', 2_000),
      });
      run.status = 'done';
      run.currentStep = 'done';
      run.ownerPid = null;
      await storeRun(runs, run);
      const listed = await app.get(RunQueriesService).list({ part: 'all', q: '' });
      const flow = await app.get(RunQueriesService).flow('proj-loop');
      expect(listed.runs.find((item) => item.key === 'proj-loop')?.durationMs).toBe(21_000);
      expect(flow.metrics.durationMs).toBe(21_000);
    } finally {
      await app.close();
    }
  });
});
