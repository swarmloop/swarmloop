import { storeRun } from '../../testing/store-run.spec-helpers';
import { stateOfStatus, writeRunState } from '../../history/run-state';
import 'reflect-metadata';

import { mkdtemp } from 'fs/promises';

import { tmpdir } from 'os';

import { join } from 'path';

import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { seedCall } from '../../history/agent-calls/agent-call.spec-helpers';
import { DocumentRepository } from '../../history/documents/document.repository';

import { RunRepository } from '../../history/runs/run.repository';

import { VisitRepository } from '../../history/visits/visit.repository';

import { FlowRepository } from '../../history/documents/flow.repository';

import { LiveHub } from '../../live/live.hub';

import { CheckCommandRepository } from '../../history/commands/check-command.repository';

import { RunQueriesService } from './run-queries.service';

import { RunSubtaskCommandsService } from '../run-commands/run-subtask-commands.service';

import { NotFoundException } from '@nestjs/common';
import { partsTouched } from './flow-parts';
import { save, visit } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';

describe('runs api', () => {
  it('reports closed step time, the open step start, and live session peaks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-clock-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const visits = app.get(VisitRepository);
      const flows = app.get(FlowRepository);
      const hub = app.get(LiveHub);
      const run = await runs.begin('proj-clock', 'research');
      const started = run.stepStartedAt;
      await storeRun(runs, run);
      expect((await runs.findRun('proj-clock'))?.stepStartedAt).toBe(started);
      await visits.finishVisit(run, {
        ...visit('prepare', 'done'),
        durationMs: 5_000,
        samples: [{ sampledAt: new Date().toISOString(), cpuPercent: 12, rssBytes: 1024, source: 'agent' }],
      });
      hub.log({
        key: 'proj-clock',
        step: 'research',
        at: 0,
        text: 'live\n',
        samples: [{ at: new Date().toISOString(), cpu: 80, memory: 4096, source: 'agent' }],
      });
      const flow = await app.get(RunQueriesService).flow('proj-clock');
      expect(flow.stepStartedAt).toBe(started);
      expect(flow.status).toBe('running');
      expect(flow.metrics.durationMs).toBe(5_000);
      expect(flow.metrics.closedStarts).toEqual([started]);
      expect(flow.metrics.cpuPeak).toBe(80);
      expect(flow.metrics.memPeak).toBe(4096);
      run.stepStartedAt = null;
      await storeRun(runs, run);
      await visits.finishVisit(run, { ...visit('research', 'failed'), durationMs: 4 });
      const later = await app.get(RunQueriesService).flow('proj-clock');
      expect(later.metrics.closedStarts).toEqual([started]);
      expect(later.metrics.durationMs).toBe(5_004);
      await flows.noteFlow('proj-wait', ['planning'], null);
      const waiting = await runs.findRun('proj-wait');
      expect(waiting?.status).toBe('waiting');
      expect(waiting?.stepStartedAt).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('gives the running visit of a step every sample the live hub holds, so a page loaded mid-step shows the whole chart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-live-samples-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const hub = app.get(LiveHub);
      await storeRun(runs, await runs.begin('proj-live', 'research'));
      const sample = (at: string, source: string) => ({ at, cpu: 10, memory: 20, source });
      hub.log({ key: 'proj-live', step: 'research', at: 0, text: 'a\n', samples: [sample('t1', 'agent')] });
      hub.log({ key: 'proj-live', step: 'research', at: 2, text: 'b\n', samples: [sample('t2', 'agent')] });
      hub.log({ key: 'proj-live', step: 'research', at: 4, text: 'c\n', samples: [sample('t3', 'agent')] });
      const detail = await app.get(RunQueriesService).step('proj-live', 'research');
      const running = detail.visits.at(-1);
      expect(running?.status).toBe('running');
      expect(running?.samples.map((item) => item.at)).toEqual(['t1', 't2', 't3']);
    } finally {
      await app.close();
    }
  });

  it('shows the tasks of a split run with their own runs, and the parent only with its own cost', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-split-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-split', 'implement');
      await storeRun(runs, parent);
      await seedCall(app.get(AgentCallRepository), { runKey: parent.key, usd: 1 });
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string, status: string) => ({
        id,
        title: id.toUpperCase(),
        description: '',
        depends: [],
        files: [],
        proof: '',
        status,
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task('a', 'green'), task('b', 'merged')]));
      await documents.putDocument(parent, 'contract', 'decisions:\n- subtask a: store UTC\n');
      const child = await runs.openSubtask('proj-split-a', parent.id, 'a');
      writeRunState(child, { status: 'done', currentStep: 'ci' });
      await storeRun(runs, child);
      await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 2.5 });

      const flow = await app.get(RunQueriesService).flow('proj-split');

      expect(flow.taskLine).toBe('Split: 2 tasks · 1 merged');
      expect(flow.mergeQueue).toEqual([{ id: 'a', title: 'A' }]);
      expect(flow).not.toHaveProperty('decisions');
      expect((await app.get(RunQueriesService).brief('proj-split')).decisions).toEqual([
        expect.objectContaining({ taskId: 'a', text: 'store UTC', at: null }),
      ]);
      const [a, b] = flow.tasks ?? [];
      expect(a?.run).toMatchObject({ key: 'proj-split-a', currentStep: 'ci', usd: 2.5 });
      expect(b?.run).toBeUndefined();
      expect(flow.metrics.usd).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('gives a task with a merge request its result: merged files, else commit paths, and whether its proof held', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-result-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-result', 'implement');
      await storeRun(runs, parent);
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string) => ({
        id,
        title: id.toUpperCase(),
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'waiting',
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify(['a', 'b', 'c', 'd'].map(task)));
      const open = async (id: string, status: 'done' | 'merged' | 'failed' | 'running', withRequest: boolean) => {
        const child = await runs.openSubtask(`proj-result-${id}`, parent.id, id);
        child.status = status === 'merged' ? 'done' : status;
        child.mergeOutcome = status === 'merged' ? JSON.stringify({ merged: {} }) : null;
        Object.assign(child, stateOfStatus(child));
        await storeRun(runs, child);
        if (withRequest) {
          await documents.putDocument(child, 'merge_request', 'https://host/mr/1');
        }
        return child;
      };
      await documents.putDocument(await open('a', 'merged', true), 'merged_files', 'src/a.ts\nsrc/b.ts\n');
      await documents.putDocument(await open('b', 'done', true), 'commit', 'repo\tsrc/c.ts\n');
      await open('c', 'failed', true);
      await open('d', 'running', false);

      const results = Object.fromEntries(
        ((await app.get(RunQueriesService).flow('proj-result')).tasks ?? []).map((t) => [t.id, t.run?.result]),
      );

      expect(results['a']).toEqual({ files: ['src/a.ts', 'src/b.ts'], proofMet: true });
      expect(results['b']).toEqual({ files: ['src/c.ts'], proofMet: true });
      expect(results['c']).toEqual({ files: [], proofMet: false });
      expect(results['d']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('tells a done subtask what its merge waits for, and nothing once it is merged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-merge-wait-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-queue', 'implement');
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string, note?: string) => ({
        id,
        title: id,
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'green',
        note,
      });
      await documents.putDocument(
        parent,
        'subtasks',
        JSON.stringify([task('a', 'waiting for b, which is blocked'), task('b')]),
      );
      for (const id of ['a', 'b']) {
        const child = await runs.openSubtask(`proj-queue-${id}`, parent.id, id);
        child.status = 'done';
        child.mergeOutcome =
          id === 'b' ? JSON.stringify({ merged: { demo: { sha: 'abc', by: null, at: 'x', url: null } } }) : null;
        await storeRun(runs, child);
      }

      const queries = app.get(RunQueriesService);

      expect((await queries.flow('proj-queue-a')).mergeWait).toBe('waiting for b, which is blocked');
      expect((await queries.flow('proj-queue-b')).mergeWait).toBeUndefined();
      const listed = (await queries.list({ part: 'all', q: '', parent: 'proj-queue' })).runs;
      expect(listed.find((run) => run.key === 'proj-queue-a')?.mergeWait).toBe('waiting for b, which is blocked');
      expect(listed.find((run) => run.key === 'proj-queue-b')).not.toHaveProperty('mergeWait');
    } finally {
      await app.close();
    }
  });

  it('shows a resumed blocked subtask as running on the parent page and on its own page, with no skip offered', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-resumed-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-resumed', 'implement');
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      // The parent is blocked and runs no pass, so its stored copy still says blocked.
      const stored = { id: 'b', title: 'B', description: '', depends: [], files: [], proof: '', status: 'blocked' };
      await documents.putDocument(parent, 'subtasks', JSON.stringify([stored]));
      const child = await runs.openSubtask('proj-resumed-b', parent.id, 'b');
      writeRunState(child, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, child);

      const queries = app.get(RunQueriesService);

      const shown = (await queries.flow('proj-resumed')).tasks?.[0];
      expect(shown?.status).toBe('running');
      expect(shown?.run?.state).toBe('working');
      expect((await queries.flow('proj-resumed-b')).state).toBe('working');
    } finally {
      await app.close();
    }
  });

  it('gives a task run the reason of its wait, so a limit wait is told from a wait for a person', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-task-wait-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-wait-task', 'implement');
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string) => ({
        id,
        title: id,
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'waiting',
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task('a')]));
      const child = await runs.openSubtask('proj-wait-task-a', parent.id, 'a');
      writeRunState(child, {
        status: 'waiting',
        currentStep: 'implement',
        reason: { code: 'RUNTIME_LIMIT', message: 'limit', limit: { runtime: 'x', resumesAt: '2026-11-13T10:00:00Z' } },
      });
      await storeRun(runs, child);

      const shown = (await app.get(RunQueriesService).flow('proj-wait-task')).tasks?.[0];

      expect(shown?.run).toMatchObject({ state: 'waiting', stateReason: { code: 'RUNTIME_LIMIT' } });
    } finally {
      await app.close();
    }
  });

  it('reads a task that waits on open questions the way the run list does, so both pages put it first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-task-ask-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-ask', 'implement');
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string) => ({
        id,
        title: id,
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'waiting',
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task('a'), task('b')]));
      const working = await runs.openSubtask('proj-ask-a', parent.id, 'a');
      writeRunState(working, { status: 'running', currentStep: 'implement' });
      await storeRun(runs, working);
      const asking = await runs.openSubtask('proj-ask-b', parent.id, 'b');
      writeRunState(asking, { status: 'waiting', currentStep: 'research' });
      await storeRun(runs, asking);
      await documents.putDocument(asking, 'questions', '- Which branch?\n');
      runs.notify('proj-ask-b');

      const queries = app.get(RunQueriesService);
      const shown = (await queries.flow('proj-ask')).tasks ?? [];
      const listed = (await queries.list({ part: 'all', q: '', parent: 'proj-ask' })).runs;

      const reading = (state: string | undefined, code: string | undefined) => [state, code];
      expect(shown.map((item) => reading(item.run?.state, item.run?.stateReason?.code))).toEqual([
        reading('working', undefined),
        reading('waiting', 'NEEDS_ANSWERS'),
      ]);
      for (const item of shown) {
        const row = listed.find((run) => run.key === item.run?.key);
        expect(reading(row?.state, row?.stateReason?.code)).toEqual(
          reading(item.run?.state, item.run?.stateReason?.code),
        );
      }
    } finally {
      await app.close();
    }
  });

  it('gives the parent its epic totals and depends on each task', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-epic-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-epic', 'implement');
      await storeRun(runs, parent);
      await seedCall(app.get(AgentCallRepository), { runKey: parent.key, usd: 1 });
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = (id: string, depends: string[]) => ({
        id,
        title: id.toUpperCase(),
        description: '',
        depends,
        files: [],
        proof: '',
        status: 'waiting',
      });
      await documents.putDocument(parent, 'subtasks', JSON.stringify([task('a', []), task('b', ['a'])]));
      const child = await runs.openSubtask('proj-epic-a', parent.id, 'a');
      await storeRun(runs, child);
      await seedCall(app.get(AgentCallRepository), { runKey: child.key, usd: 2.5 });
      const alone = await runs.begin('proj-alone', 'implement');
      await storeRun(runs, alone);
      await seedCall(app.get(AgentCallRepository), { runKey: alone.key, usd: 4 });

      const queries = app.get(RunQueriesService);
      const flow = await queries.flow('proj-epic');
      const listed = (await queries.list()).runs;

      expect(flow.epic?.usd).toBe(3.5);
      expect(flow.epic?.durationMs).toBeGreaterThanOrEqual(0);
      expect(flow.tasks?.map((t) => t.depends)).toEqual([[], ['a']]);
      expect(listed.find((run) => run.key === 'proj-epic')?.epic?.usd).toBe(3.5);
      expect(listed.find((run) => run.key === 'proj-epic-a')?.epic).toBeUndefined();
      expect(listed.find((run) => run.key === 'proj-alone')?.epic).toBeUndefined();
      expect((await queries.flow('proj-alone')).epic).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('opens the subtask of a run for the person who started the parent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-subtask-owner-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const parent = await runs.begin('proj-owner', 'implement');
      parent.startedBy = 'alice';
      parent.projects = 'demo';
      await storeRun(runs, parent);
      await documents.putDocument(
        parent,
        'requirements',
        JSON.stringify({ prompt: 'x', plan: { items: ['x'], decision: 'approve' } }),
      );
      const task = {
        id: 'a',
        title: 'A',
        description: '',
        depends: [],
        files: [],
        proof: '',
        status: 'pending' as const,
      };

      const child = await app.get(RunSubtaskCommandsService).openSubtask(parent, task);

      expect(child.startedBy).toBe('alice');
    } finally {
      await app.close();
    }
  });

  it('carries only the rows of the latest checks attempt in the flow', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-check-rows-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const commands = app.get(CheckCommandRepository);
      const run = await runs.begin('proj-rows', 'checks');
      await storeRun(runs, run);
      expect((await app.get(RunQueriesService).flow('proj-rows')).checkCommands).toBeUndefined();
      await commands.add({ runId: run.id, attemptId: 'att-1', repo: 'api', command: 'npm test', commandIndex: 0 });
      const second = await commands.add({
        runId: run.id,
        attemptId: 'att-2',
        repo: 'api',
        command: 'npm run lint',
        name: 'lint',
        commandIndex: 0,
      });
      await commands.save({ ...second, status: 'running' });
      const flow = await app.get(RunQueriesService).flow('proj-rows');
      expect(flow.checkCommands?.map((row) => [row.attempt, row.name, row.status])).toEqual([
        ['att-2', 'lint', 'running'],
      ]);
    } finally {
      await app.close();
    }
  });

  it('carries the failed pass of a waiting run on its view and its list row, and drops it once cleared', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-pass-failure-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const queries = app.get(RunQueriesService);
      const run = await runs.openWaiting('proj-pass', root);
      const failure = {
        message: 'implement failed: boom (E-abcd1234)',
        errorId: 'E-abcd1234',
        since: '2026-12-14T10:00:00.000Z',
      };
      expect((await queries.flow('proj-pass')).lastPassFailure).toBeNull();
      await runs.recordPassFailure(run.key, failure);
      const flow = await queries.flow('proj-pass');
      const listed = await queries.list({ part: 'all', q: '' });
      expect(flow.lastPassFailure).toEqual(failure);
      expect(listed.runs.find((row) => row.key === 'proj-pass')?.lastPassFailure).toEqual(failure);
      expect(flow.status).toBe('waiting');
      await runs.recordPassFailure(run.key, null);
      expect((await queries.flow('proj-pass')).lastPassFailure).toBeNull();
      expect(
        (await queries.list({ part: 'all', q: '' })).runs.find((row) => row.key === 'proj-pass')?.lastPassFailure,
      ).toBeNull();
    } finally {
      await app.close();
    }
  });

  describe('the reads of the run page tabs', () => {
    const REVISIONS = [1, 2].map((version) => ({
      version,
      reason: 'a person asked',
      summary: `revision ${version}`,
      added: [],
      changed: [],
      dropped: [],
      at: '2026-12-14T10:00:00.000Z',
    }));
    const task = {
      id: 'a',
      title: 'Store times',
      description: '',
      depends: [],
      files: [],
      proof: '',
      status: 'green',
    };

    it('carries the latest plan revision beside the tasks, and has no conversation on the page', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-tab-conversation-'));
      const app = await seededBoot(root);
      try {
        const run = await save(app.get(RunRepository), 'proj-tab-c', 'plan', 'waiting');
        const documents = app.get(DocumentRepository);
        const queries = app.get(RunQueriesService);
        expect((await queries.flow('proj-tab-c')).planRevision).toBeUndefined();
        await documents.putDocument(run, 'plan_chat', JSON.stringify({ entries: [], revisions: REVISIONS }));
        const flow = await queries.flow('proj-tab-c');
        expect(flow.planRevision?.version).toBe(2);
        expect(flow).not.toHaveProperty('conversation');
        expect((await queries.conversation('proj-tab-c')).revisions).toHaveLength(2);
        expect(partsTouched([{ kind: 'document', key: 'proj-tab-c', document: 'plan_chat' }])).toContain('tasks');
      } finally {
        await app.close();
      }
    });

    it('reads the brief of a run with its plan, its latest revision and the decisions of an epic', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-tab-brief-'));
      const app = await seededBoot(root);
      try {
        const documents = app.get(DocumentRepository);
        const queries = app.get(RunQueriesService);
        const run = await save(app.get(RunRepository), 'proj-tab-b', 'plan', 'waiting');
        await documents.putDocument(
          run,
          'requirements',
          JSON.stringify({ prompt: 'Store times', plan: { items: ['x'] } }),
        );
        await documents.putDocument(run, 'plan_chat', JSON.stringify({ entries: [], revisions: REVISIONS }));
        await documents.putDocument(run, 'contract', 'decisions:\n- subtask a: store UTC\n');
        await documents.putDocument(run, 'subtasks', JSON.stringify([task]));
        const view = await queries.brief('proj-tab-b');
        expect(view.brief).toMatchObject({ planned: false, instructions: [], task: null });
        expect((await queries.flow('proj-tab-b')).brief).toEqual({ planned: false });
        expect(view.requirements?.prompt).toBe('Store times');
        expect(view.planRevision?.version).toBe(2);
        expect(view.decisions.map((decision) => decision.text)).toEqual(['store UTC']);
      } finally {
        await app.close();
      }
    });

    it('reads the latest stored document of a kind with its time, and says not found for none', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-tab-document-'));
      const app = await seededBoot(root);
      try {
        const run = await save(app.get(RunRepository), 'proj-tab-d', 'plan', 'waiting');
        const documents = app.get(DocumentRepository);
        const queries = app.get(RunQueriesService);
        await documents.putDocument(run, 'diff', 'first');
        await documents.putDocument(run, 'diff', 'second');
        expect(await queries.document('proj-tab-d', 'diff')).toEqual({
          kind: 'diff',
          body: 'second',
          createdAt: expect.any(String),
        });
        await expect(queries.document('proj-tab-d', 'plan')).rejects.toBeInstanceOf(NotFoundException);
        await expect(queries.document('proj-none', 'diff')).rejects.toBeInstanceOf(NotFoundException);
      } finally {
        await app.close();
      }
    });
  });
});
