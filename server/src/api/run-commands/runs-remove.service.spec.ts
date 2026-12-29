import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../config/env/env';
import { runFolder } from '../../core/files/run-folder';
import { attachmentsDir } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { RunDependencyRepository } from '../../history/runs/dependencies/run-dependency.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { AgentCallRepository } from '../../history/agent-calls/agent-call.repository';
import { AgentCallTextRepository } from '../../history/agent-calls/agent-call-text.repository';
import { VisitRepository } from '../../history/visits/visit.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { EventRepository } from '../../history/documents/event.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { LiveHub } from '../../live/live.hub';
import type { LiveChange } from '../../live/change';
import { RunCommandsService } from './run-commands.service';
import { CommandService } from '../../pipeline/commands/command.service';
import { CodeHostRegistry } from '../../integrations/code-host/code-host.registry';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { renderMergeRequest } from '../../steps/merge-request/record';
import { loggedCall, save, visit } from '../../testing/runs.spec-helpers';
import { seededBoot } from '../runs-boot.spec-helpers';

/** The merge request document of one open request on the web repository. */
function mergeRequestOf(iid: number): string {
  return renderMergeRequest([
    {
      project: 'group/web',
      iid,
      url: `https://gitlab.example/group/web/-/merge_requests/${iid}`,
      draft: true,
      summary: '',
    },
  ]);
}

describe('runs api', () => {
  it('removes the run of a backlog task, finished or not, with the rows where it waits and is waited for', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-task-'));
    const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'PROJ-30', 'plan', 'waiting');
      await save(runs, 'PROJ-31', 'plan', 'waiting');
      await runs.change('PROJ-30', (row) => {
        row.backlogId = 1;
        row.taskId = 'a';
        row.attachmentsOwner = 'backlog.1.task.owner';
      });
      const config = app.get(AppConfig);
      const taskFiles = join(attachmentsDir(config, 'backlog.1.task.owner'), 'a.png');
      await mkdir(attachmentsDir(config, 'backlog.1.task.owner'), { recursive: true });
      await writeFile(taskFiles, 'png');
      const [first, second] = [(await runs.findRun('PROJ-30'))!.id, (await runs.findRun('PROJ-31'))!.id];
      const dependencies = app.get(RunDependencyRepository);
      await dependencies.replace(first, [second]);
      await dependencies.replace(second, [first]);

      await app.get(RunCommandsService).remove('PROJ-30');

      expect(await runs.findRun('PROJ-30')).toBeNull();
      expect(existsSync(taskFiles)).toBe(false);
      expect(existsSync(runFolder(root, 'backlog.1.task.owner'))).toBe(false);
      expect((await dependencies.linksOf(second)).dependsOn).toEqual([]);
      expect(await dependencies.dependentsOf([second])).toEqual(new Map());
    } finally {
      await app.close();
    }
  });

  it('removes the rows and files of one run and leaves the shared store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      const visits = app.get(VisitRepository);
      const flows = app.get(FlowRepository);
      const events = app.get(EventRepository);
      const checkouts = app.get(CheckoutRepository);
      const run = await save(runs, 'PROJ-20', 'plan', 'waiting');
      const now = new Date().toISOString();
      const call = {
        model: 'grok',
        startedAt: now,
        finishedAt: now,
        durationMs: 1,
        requestText: 'req',
        responseText: 'res',
      };
      const removedCall = await loggedCall(app.get(AgentCallRepository), call);
      const keptCall = await loggedCall(app.get(AgentCallRepository), call);
      await visits.finishVisit(run, {
        ...visit('plan', 'done'),
        samples: [{ sampledAt: now, cpuPercent: 1, rssBytes: 2, source: 'agent' }],
        callIds: [removedCall],
      });
      await documents.putDocument(run, 'requirements', 'body\n');
      await flows.noteFlow('PROJ-20', ['planning'], null);
      await events.recordLoop(run, 'review', 1, 'again');
      await checkouts.savePaste('PROJ-20', 'http://paste', 'pasted');
      await checkouts.saveCheckout('demo', join(root, 'demo'));
      const kept = await save(runs, 'keep', 'plan', 'waiting');
      await documents.putDocument(kept, 'requirements', 'stay\n');
      await visits.finishVisit(kept, { ...visit('plan', 'done'), callIds: [keptCall] });
      const data = join(root, 'data');
      await mkdir(join(data, 'runs', 'PROJ-20', 'logs'), { recursive: true });
      await mkdir(join(data, 'runs', 'PROJ-20-b', 'logs'), { recursive: true });
      await mkdir(join(root, 'worktrees', 'PROJ-20'), { recursive: true });
      await writeFile(join(data, 'runs', 'PROJ-20', 'logs', 'a-log.txt'), 'out\n');
      await writeFile(join(data, 'runs', 'PROJ-20-b', 'logs', 'a-log.txt'), 'out\n');
      await writeFile(join(data, 'swarmloop-empty-env'), '');
      await writeFile(join(data, 'swarmloop.sqlite'), 'the database of an old install');
      await writeFile(join(root, 'worktrees', 'PROJ-20', 'keep.txt'), 'keep\n');
      const stats = await visits.listStats(run.id);
      const ids = stats.map((stat) => stat.id);
      expect(ids).toHaveLength(1);
      const hub = app.get(LiveHub);
      hub.log({ key: 'PROJ-20', step: 'plan', body: '', usage: { tokensIn: 1, tokensOut: 1, usd: 1 } });
      const seen: LiveChange[] = [];
      const off = hub.onChanged((change) => seen.push(change));
      await runs.remove(run);
      off();
      expect(seen).toEqual([{ kind: 'removed', key: 'PROJ-20', scope: [{ backlogId: null, milestoneId: null }] }]);
      expect(hub.spendOf('PROJ-20')).toBeUndefined();
      expect(await runs.findRun('PROJ-20')).toBeNull();
      expect(await documents.listDocuments(run.id)).toEqual([]);
      expect(await visits.listStats(run.id)).toEqual([]);
      expect(await visits.listSamples(ids)).toEqual([]);
      expect(await visits.listExchanges(ids)).toEqual([]);
      expect(await app.get(AgentCallTextRepository).withText([removedCall, keptCall])).toEqual(new Set([keptCall]));
      expect(await events.listLoops(run.id)).toEqual([]);
      expect(await flows.listFlows(run.id)).toEqual([]);
      expect(await checkouts.listPastes('PROJ-20')).toEqual([]);
      expect(await runs.findRun('keep')).not.toBeNull();
      expect(await documents.listDocuments(kept.id)).toHaveLength(1);
      expect((await checkouts.listCheckouts()).map((row) => row.name)).toEqual(['demo']);
      expect(existsSync(join(data, 'runs', 'PROJ-20'))).toBe(false);
      expect(existsSync(join(data, 'runs', 'PROJ-20-b', 'logs', 'a-log.txt'))).toBe(true);
      expect(existsSync(join(data, 'swarmloop-empty-env'))).toBe(true);
      expect(existsSync(join(data, 'swarmloop.sqlite'))).toBe(true);
      expect(existsSync(join(root, 'worktrees', 'PROJ-20', 'keep.txt'))).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('removes only the run folder of the run, not that of a run whose key it prefixes or ends in', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-prefix-'));
    const app = await seededBoot(root);
    try {
      const runs = app.get(RunRepository);
      const proj = await save(runs, 'proj', 'plan', 'waiting');
      await save(runs, 'proj-plan', 'plan', 'waiting');
      const data = join(root, 'data');
      await mkdir(join(data, 'agent-state', 'marker'), { recursive: true });
      await writeFile(join(data, 'agent-state', 'marker', 'keep.txt'), 'keep\n');
      for (const key of ['proj', 'proj-plan']) {
        await mkdir(join(data, 'runs', key, 'logs'), { recursive: true });
        await writeFile(join(data, 'runs', key, 'logs', 'a-log.txt'), 'out\n');
      }
      await writeFile(join(data, 'swarmloop-empty-env'), '');

      await runs.remove(proj);

      expect(existsSync(join(data, 'runs', 'proj'))).toBe(false);
      expect(existsSync(join(data, 'runs', 'proj-plan', 'logs', 'a-log.txt'))).toBe(true);
      expect(existsSync(join(data, 'agent-state', 'marker', 'keep.txt'))).toBe(true);
      expect(existsSync(join(data, 'swarmloop-empty-env'))).toBe(true);
      expect(await runs.findRun('proj-plan')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  it('stops a run before deleting its rows and files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-'));
    const events: string[] = [];
    const hold = {
      stopped: () => false,
      release: () => {
        events.push('release');
      },
    };
    const pipeline = {
      startDetached: jest.fn(),
      interrupt: jest.fn(async () => {
        events.push('interrupt');
        return { kind: 'left', hold };
      }),
    };
    const folders = { remove: jest.fn() };
    const app = await seededBoot(root, pipeline, folders);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'proj-70', 'implement', 'running');
      const file = join(root, 'data', 'runs', 'proj-70', 'logs', 'a-log.txt');
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, 'out\n');
      folders.remove.mockImplementation(async () => {
        events.push('worktrees');
        expect(existsSync(file)).toBe(true);
        expect(await runs.findRun('proj-70')).not.toBeNull();
      });
      expect(await app.get(RunCommandsService).remove('proj-70')).toEqual({ key: 'proj-70' });
      expect(events).toEqual(['interrupt', 'worktrees', 'release']);
      expect(pipeline.interrupt).toHaveBeenCalledWith('proj-70', { command: 'remove' });
      expect(folders.remove).toHaveBeenCalledWith('proj-70');
      expect(await runs.findRun('proj-70')).toBeNull();
      expect(existsSync(file)).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("deletes a run with its worktrees, agent state, /tmp folders and setup output, and keeps another run's", async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-folders-'));
    const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'PROJ-30', 'implement', 'idle');
      await save(runs, 'PROJ-30-a', 'implement', 'idle');
      const data = join(root, 'data');
      const leave = async (key: string) => {
        const folders = [
          join(root, 'worktrees', key, 'demo'),
          join(data, 'runs', key, 'agent-state', 'implement'),
          join(root, 'worktrees', '.tmp', key, 'implement'),
          join(data, 'runs', key, 'logs'),
        ];
        for (const folder of folders) {
          await mkdir(folder, { recursive: true });
        }
        const files = [
          join(data, 'runs', key, 'logs', 'setup-output-log.txt'),
          join(data, 'runs', key, 'logs', 'checks-att-command-0-log.txt'),
        ];
        for (const file of files) {
          await writeFile(file, 'x\n');
        }
        return [...folders, ...files];
      };
      const own = await leave('PROJ-30');
      const other = await leave('PROJ-30-a');

      await app.get(RunCommandsService).remove('PROJ-30');

      expect(own.map((path) => existsSync(path))).toEqual(own.map(() => false));
      expect(other.map((path) => existsSync(path))).toEqual(other.map(() => true));
      expect(existsSync(join(root, 'worktrees', 'PROJ-30'))).toBe(false);
      expect(existsSync(join(data, 'runs', 'PROJ-30', 'agent-state'))).toBe(false);
      expect(existsSync(join(root, 'worktrees', '.tmp', 'PROJ-30'))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('keeps a run when stop fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-busy-'));
    const pipeline = {
      startDetached: jest.fn(),
      interrupt: jest.fn().mockResolvedValue({ kind: 'stopped' }),
    };
    const folders = { remove: jest.fn() };
    const app = await seededBoot(root, pipeline, folders);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'proj-71', 'implement', 'running');
      const file = join(root, 'data', 'proj-71-implement-output.txt');
      await writeFile(file, 'out\n');
      await expect(app.get(RunCommandsService).remove('proj-71')).rejects.toBeInstanceOf(ConflictException);
      expect(folders.remove).not.toHaveBeenCalled();
      expect(await runs.findRun('proj-71')).not.toBeNull();
      expect(existsSync(file)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('ends refused when a Stop overtakes it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-overtaken-'));
    const release = jest.fn();
    const hold = { stopped: () => true, release };
    const pipeline = { startDetached: jest.fn(), interrupt: jest.fn().mockResolvedValue({ kind: 'left', hold }) };
    const folders = { remove: jest.fn() };
    const app = await seededBoot(root, pipeline, folders);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'proj-72', 'implement', 'running');
      await expect(app.get(RunCommandsService).remove('proj-72')).rejects.toBeInstanceOf(ConflictException);
      expect(folders.remove).not.toHaveBeenCalled();
      expect(await runs.findRun('proj-72')).not.toBeNull();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('deletes nothing until the drive has left', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-wait-'));
    let asked!: () => void;
    const askedNow = new Promise<void>((resolve) => (asked = resolve));
    let leave!: (value: unknown) => void;
    const release = jest.fn();
    const hold = { stopped: () => false, release };
    const pipeline = {
      startDetached: jest.fn(),
      interrupt: jest.fn(() => {
        asked();
        return new Promise((resolve) => (leave = resolve));
      }),
    };
    const folders = { remove: jest.fn() };
    const app = await seededBoot(root, pipeline, folders);
    try {
      const runs = app.get(RunRepository);
      await save(runs, 'proj-73', 'implement', 'running');
      const file = join(root, 'data', 'runs', 'proj-73', 'logs', 'a-log.txt');
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, 'out\n');
      const removing = app.get(RunCommandsService).remove('proj-73');
      await askedNow;

      expect(folders.remove).not.toHaveBeenCalled();
      expect(await runs.findRun('proj-73')).not.toBeNull();
      expect(existsSync(file)).toBe(true);

      leave({ kind: 'left', hold });
      expect(await removing).toEqual({ key: 'proj-73' });
      expect(folders.remove).toHaveBeenCalledWith('proj-73');
      expect(await runs.findRun('proj-73')).toBeNull();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('answers not found when the run is missing and rejects a bad key', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-delete-missing-'));
    const pipeline = { startDetached: jest.fn(), interrupt: jest.fn() };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunCommandsService);
      await expect(runs.remove('missing-run')).rejects.toBeInstanceOf(NotFoundException);
      await expect(runs.remove('Bad Key')).rejects.toBeInstanceOf(BadRequestException);
      expect(pipeline.interrupt).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('removes an epic with its parts and closes none of their merge requests when removal keeps them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-keep-'));
    const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      await save(runs, 'PROJ-50', 'implement', 'idle');
      const plain = (await runs.findRun('PROJ-50'))!;
      await documents.putDocument(plain, ARTIFACTS.repos.kind, 'web');
      await documents.putDocument(plain, ARTIFACTS.mergeRequest.kind, mergeRequestOf(7));
      await save(runs, 'PROJ-60', 'implement', 'idle');
      await runs.change('PROJ-60', (row) => {
        row.epicAt = '2026-11-12T10:00:00.000Z';
      });
      const parent = (await runs.findRun('PROJ-60'))!;
      await runs.openSubtask('PROJ-60-a', parent.id, 'a', null, null);
      const part = (await runs.findRun('PROJ-60-a'))!;
      await documents.putDocument(part, ARTIFACTS.repos.kind, 'web');
      await documents.putDocument(part, ARTIFACTS.mergeRequest.kind, mergeRequestOf(9));
      const closeMergeRequest = jest.fn().mockResolvedValue(undefined);
      Object.assign(app.get(CodeHostRegistry), { hostFor: () => Promise.resolve({ closeMergeRequest }) });
      const service = app.get(RunCommandsService);
      app.get(CommandService).register('remove', (key, payload) => service.remove(key, payload.keepRequests === true));

      await service.remove('PROJ-50', true);
      await service.remove('PROJ-60', true);

      expect(closeMergeRequest).not.toHaveBeenCalled();
      expect(await runs.findRun('PROJ-50')).toBeNull();
      expect(await runs.findRun('PROJ-60')).toBeNull();
      expect(await runs.findRun('PROJ-60-a')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('closes an epic parts merge requests as removal always did, and leaves the request of a plain run open', async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-close-'));
    const pipeline = { startDetached: jest.fn(), stop: jest.fn().mockResolvedValue({ kind: 'stopped' }) };
    const app = await seededBoot(root, pipeline);
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      await save(runs, 'PROJ-50', 'implement', 'idle');
      const plain = (await runs.findRun('PROJ-50'))!;
      await documents.putDocument(plain, ARTIFACTS.repos.kind, 'web');
      await documents.putDocument(plain, ARTIFACTS.mergeRequest.kind, mergeRequestOf(7));
      await save(runs, 'PROJ-60', 'implement', 'idle');
      await runs.change('PROJ-60', (row) => {
        row.epicAt = '2026-11-12T10:00:00.000Z';
      });
      const parent = (await runs.findRun('PROJ-60'))!;
      await runs.openSubtask('PROJ-60-a', parent.id, 'a', null, null);
      const part = (await runs.findRun('PROJ-60-a'))!;
      await documents.putDocument(part, ARTIFACTS.repos.kind, 'web');
      await documents.putDocument(part, ARTIFACTS.mergeRequest.kind, mergeRequestOf(9));
      const closeMergeRequest = jest.fn().mockRejectedValue(new Error('close refused'));
      Object.assign(app.get(CodeHostRegistry), { hostFor: () => Promise.resolve({ closeMergeRequest }) });
      const service = app.get(RunCommandsService);
      app.get(CommandService).register('remove', (key, payload) => service.remove(key, payload.keepRequests === true));

      await service.remove('PROJ-50');
      expect(closeMergeRequest).not.toHaveBeenCalled();
      expect(await runs.findRun('PROJ-50')).toBeNull();

      await service.remove('PROJ-60');
      expect(closeMergeRequest).toHaveBeenCalledWith('group/web', 9);
      expect(await runs.findRun('PROJ-60-a')).toBeNull();
      expect(await runs.findRun('PROJ-60')).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("closes a working part's merge request only after the part's step has left, and removes the part then", async () => {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-working-'));
    let partLeft: () => void = () => undefined;
    const leaving = new Promise<void>((resolve) => (partLeft = resolve));
    let partAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (partAsked = resolve));
    const release = jest.fn();
    const hold = { stopped: () => false, release };
    const interrupt = jest.fn(async (key: string) => {
      if (key === 'PROJ-60-a') {
        partAsked();
        await leaving;
      }
      return { kind: 'left', hold };
    });
    const app = await seededBoot(root, { startDetached: jest.fn(), interrupt });
    try {
      const runs = app.get(RunRepository);
      const documents = app.get(DocumentRepository);
      await save(runs, 'PROJ-60', 'implement', 'idle');
      await runs.change('PROJ-60', (row) => {
        row.epicAt = '2026-11-12T10:00:00.000Z';
      });
      const parent = (await runs.findRun('PROJ-60'))!;
      await runs.openSubtask('PROJ-60-a', parent.id, 'a', null, null);
      const part = (await runs.findRun('PROJ-60-a'))!;
      await documents.putDocument(part, ARTIFACTS.repos.kind, 'web');
      await documents.putDocument(part, ARTIFACTS.mergeRequest.kind, mergeRequestOf(9));
      const closeMergeRequest = jest.fn().mockResolvedValue(undefined);
      Object.assign(app.get(CodeHostRegistry), { hostFor: () => Promise.resolve({ closeMergeRequest }) });
      const service = app.get(RunCommandsService);
      app.get(CommandService).register('remove', (key, payload) => service.remove(key, payload.keepRequests === true));

      const removing = service.remove('PROJ-60');
      await asked;
      expect(closeMergeRequest).not.toHaveBeenCalled();
      expect(await runs.findRun('PROJ-60-a')).not.toBeNull();

      partLeft();
      await removing;
      expect(closeMergeRequest).toHaveBeenCalledWith('group/web', 9);
      expect(release).toHaveBeenCalled();
      expect(await runs.findRun('PROJ-60-a')).toBeNull();
      expect(await runs.findRun('PROJ-60')).toBeNull();
    } finally {
      await app.close();
    }
  });

  describe('a Stop that overtakes a Remove waiting on a working part', () => {
    /** Boots an epic whose part `PROJ-60-a` is working, with an open merge request, and asks its Remove. */
    async function removingWorkingPart(root: string, interrupts: Record<string, () => Promise<unknown>>) {
      const folders = { remove: jest.fn() };
      const closeMergeRequest = jest.fn().mockResolvedValue(undefined);
      let partAsked: () => void = () => undefined;
      const asked = new Promise<void>((resolve) => (partAsked = resolve));
      const interrupt = jest.fn(async (key: string) => {
        if (key === 'PROJ-60-a') partAsked();
        return interrupts[key]?.() ?? { kind: 'left', hold: { stopped: () => false, release: () => undefined } };
      });
      const app = await seededBoot(root, { startDetached: jest.fn(), interrupt }, folders);
      const runs = app.get(RunRepository);
      await save(runs, 'PROJ-60', 'implement', 'idle');
      await runs.change('PROJ-60', (row) => {
        row.epicAt = '2026-11-12T10:00:00.000Z';
      });
      const parent = (await runs.findRun('PROJ-60'))!;
      await runs.openSubtask('PROJ-60-a', parent.id, 'a', null, null);
      const part = (await runs.findRun('PROJ-60-a'))!;
      await app.get(DocumentRepository).putDocument(part, ARTIFACTS.repos.kind, 'web');
      await app.get(DocumentRepository).putDocument(part, ARTIFACTS.mergeRequest.kind, mergeRequestOf(9));
      Object.assign(app.get(CodeHostRegistry), { hostFor: () => Promise.resolve({ closeMergeRequest }) });
      const service = app.get(RunCommandsService);
      app.get(CommandService).register('remove', (key, payload) => service.remove(key, payload.keepRequests === true));
      return { app, runs, folders, closeMergeRequest, asked, removing: service.remove('PROJ-60') };
    }

    it('ends refused when a Stop on the working part overtakes it: the part and its open request stay', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-stopped-part-'));
      let partStopped: (value: unknown) => void = () => undefined;
      const stopped = new Promise((resolve) => (partStopped = resolve));
      const { app, runs, folders, closeMergeRequest, asked, removing } = await removingWorkingPart(root, {
        'PROJ-60-a': () => stopped,
      });
      try {
        await asked;
        partStopped({ kind: 'stopped' });

        await expect(removing).rejects.toBeInstanceOf(ConflictException);
        expect(closeMergeRequest).not.toHaveBeenCalled();
        expect(await runs.findRun('PROJ-60-a')).not.toBeNull();
        expect(folders.remove).not.toHaveBeenCalled();
        expect(await runs.findRun('PROJ-60')).not.toBeNull();
      } finally {
        await app.close();
      }
    });

    it('ends refused when a Stop on the epic overtakes it: no part is removed and the epic stays', async () => {
      const root = await mkdtemp(join(tmpdir(), 'swarmloop-runs-remove-stopped-epic-'));
      let epicStopped = false;
      const epicRelease = jest.fn();
      let partLeft: () => void = () => undefined;
      const leaving = new Promise<void>((resolve) => (partLeft = resolve));
      const { app, runs, folders, asked, removing } = await removingWorkingPart(root, {
        'PROJ-60': async () => ({ kind: 'left', hold: { stopped: () => epicStopped, release: epicRelease } }),
        'PROJ-60-a': () =>
          leaving.then(() => ({ kind: 'left', hold: { stopped: () => false, release: () => undefined } })),
      });
      try {
        await asked;
        epicStopped = true;
        partLeft();

        await expect(removing).rejects.toBeInstanceOf(ConflictException);
        expect(await runs.findRun('PROJ-60-a')).not.toBeNull();
        expect(folders.remove).not.toHaveBeenCalled();
        expect(await runs.findRun('PROJ-60')).not.toBeNull();
        expect(epicRelease).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    });
  });
});
