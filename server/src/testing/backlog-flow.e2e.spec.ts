import 'reflect-metadata';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { CommandService } from '../pipeline/commands/command.service';
import { BacklogQueries } from '../pipeline/backlog/queries';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { AttachmentStore } from '../history/files/attachment-store';
import { RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { RunRetention } from '../pipeline/housekeeping/run-retention';
import {
  BACKLOG,
  FILES,
  OWNER,
  type FlowWorld,
  deliverRun,
  driveBacklog,
  setUpBacklog,
  startFlow,
} from './backlog-flow.spec-helpers';
import { git } from './runs.spec-helpers';

const KEY = 'b01';

describe('a backlog with one milestone carries every task to the default branch', () => {
  let world: FlowWorld;
  let accepted: string[];

  beforeEach(async () => {
    world = await startFlow(KEY);
    const flow = world.flow;
    const accept = flow.app.app.get(CommandService).accept.bind(flow.app.app.get(CommandService));
    accepted = [];
    jest.spyOn(flow.app.app.get(CommandService), 'accept').mockImplementation((type, key, payload, options) => {
      accepted.push(type);
      return accept(type, key, payload, options);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runs = () => world.flow.app.app.get(RunRepository);
  const backlogs = () => world.flow.app.app.get(BacklogRepository);

  it('merges every task once and says the milestone is ready, with only the owner acting', async () => {
    const id = await setUpBacklog(world);

    await driveBacklog(world, id);
    // The pass that merged the last task reads its main while the new head is pending; the next pass reads it green.
    await world.flow.backlog().scheduler.tick();

    const flow = world.flow;
    const tasks = await backlogs().tasks(id);
    expect(tasks.map((task) => [task.slug, task.status])).toEqual([
      ['a', 'merged'],
      ['b', 'merged'],
      ['c', 'merged'],
    ]);
    // The run keeps the title of its task from the add on: research titles only a run that has none.
    for (const task of tasks) expect((await runs().findRun(task.runKey as string))?.title).toBe(`Task ${task.slug}`);
    // One run and one merge request each.
    expect(new Set(tasks.map((task) => task.runKey)).size).toBe(3);
    expect(flow.host.opened).toBe(3);
    expect(flow.host.merged.size).toBe(3);
    expect(flow.launched).toEqual(tasks.map((task) => task.runKey));
    // Every merged commit is on the default branch, and a merged before b and c.
    const clone = join(flow.app.root, 'demo');
    git(clone, ['fetch', 'origin']);
    const onMain = git(clone, ['rev-list', `origin/${world.defaultBranch}`]).split('\n');
    for (const task of tasks) expect(onMain).toContain(task.merged.demo);
    const order = tasks.map((task) => onMain.indexOf(task.merged.demo));
    expect(order[0]).toBeGreaterThan(order[1]);
    expect(order[0]).toBeGreaterThan(order[2]);
    // Every task is merged, so the milestone is ready.
    const events = await backlogs().events(id, 100);
    expect(events.filter((event) => event.kind === 'milestone-ready')).toHaveLength(1);
    // No person acted but the owner: the setup, and the only command is the start of each run.
    expect(events.filter((event) => event.kind === 'run-needs-person')).toEqual([]);
    const actions = events.filter((event) => event.kind === 'action').map((event) => event.facts);
    expect(actions.map((facts) => facts.action).sort()).toEqual(['add milestone', 'add tasks', 'create backlog']);
    expect(new Set(actions.map((facts) => facts.who))).toEqual(new Set([OWNER]));
    expect(new Set(accepted)).toEqual(new Set(['start']));
  });

  it('queues a milestone added while another is active, passes over an empty one, and starts each next one once it has a task', async () => {
    const flow = world.flow;
    const { actions } = flow.backlog();
    const task = (id: string, milestone: number) => ({
      id,
      title: `Task ${id}`,
      description: `Do ${id}.`,
      repositories: ['demo'],
      files: [FILES[id]],
      proof: [`${id}.spec.ts`],
      milestone,
    });
    const statuses = async (id: number) =>
      (await backlogs().milestones(id)).map((milestone) => [milestone.number, milestone.status]);
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;
    // A paused backlog keeps one active milestone but starts no task, so the first one stays unstarted.
    await actions.pause(OWNER, BACKLOG);
    await actions.addMilestone(OWNER, BACKLOG, { title: 'First', goal: 'One.' });
    await actions.addTasks(OWNER, BACKLOG, [task('a', 1)]);
    await flow.backlog().scheduler.tick();
    expect(await statuses(id)).toEqual([[1, 'active']]);
    // One more milestone made while M1 is active queues: an empty one, then one with its tasks.
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Empty', goal: 'Two.' });
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Third', goal: 'Three.' });
    await actions.addTasks(OWNER, BACKLOG, [task('b', 3)]);
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Fourth', goal: 'Four.' });
    await actions.addTasks(OWNER, BACKLOG, [task('c', 4)]);
    await flow.backlog().scheduler.tick();
    expect(await statuses(id)).toEqual([
      [1, 'active'],
      [2, 'queued'],
      [3, 'queued'],
      [4, 'queued'],
    ]);
    // Deleting the unstarted active milestone starts the next one that has a task, past the empty one.
    await actions.deleteMilestone(OWNER, BACKLOG, 1);
    expect(await statuses(id)).toEqual([
      [2, 'queued'],
      [3, 'active'],
      [4, 'queued'],
    ]);
    // Its task merges, the milestone is accepted, and the one after it starts.
    await actions.unpause(OWNER, BACKLOG);
    for (let round = 0; round < 40; round += 1) {
      await flow.backlog().scheduler.tick();
      const [only] = (await backlogs().tasks(id)).filter((other) => other.slug === 'b');
      if (only.status === 'merged') break;
      if (only.runKey !== null && (await runs().findRun(only.runKey)) && !flow.host.merged.size) {
        await deliverRun(world, 'b', only.runKey);
      }
      await flow.tick();
    }
    await flow.backlog().scheduler.tick();
    await actions.acceptMilestone(OWNER, BACKLOG, 3);
    expect(await statuses(id)).toEqual([
      [2, 'queued'],
      [3, 'accepted'],
      [4, 'active'],
    ]);
  });

  it('starts a task that carries attachments with copies in the run, and both keep them after the run is freed', async () => {
    const flow = world.flow;
    const files = flow.app.app.get(AttachmentStore);
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.addMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    const mockup = await files.stage('mockup.png', Buffer.from('png'));
    await actions.addTasks(OWNER, BACKLOG, [
      {
        id: 'a',
        title: 'Task a',
        description: 'Do a.',
        repositories: ['demo'],
        files: [FILES.a],
        proof: ['a.spec.ts'],
        milestone: 1,
        attachments: [mockup.id],
      },
    ]);
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;
    const [before] = await backlogs().tasks(id);
    const owner = before.attachmentsOwner as string;
    expect(owner).not.toBe(before.key);
    expect(files.names(owner)).toEqual(['mockup.png']);

    await flow.backlog().scheduler.tick();

    const [started] = await backlogs().tasks(id);
    const runKey = started.runKey as string;
    expect(started.attachmentsOwner).toBe(owner);
    expect(files.names(runKey)).toEqual(['mockup.png']);
    expect(files.names(owner)).toEqual(['mockup.png']);
    const view = await flow.app.app.get(BacklogQueries).view(BACKLOG, 'all');
    expect(view.tasks[0].attachments).toEqual([{ ...mockup, path: `/files/${owner}/attachments/mockup.png` }]);

    const state = join(flow.app.root, 'data', 'runs', runKey, 'agent-state', 'implement');
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'chat.db'), 'chat\n');
    await flow.app.app
      .get<Repository<RunEntity>>(getRepositoryToken(RunEntity))
      .update({ key: runKey }, { state: 'done', mergeOutcome: JSON.stringify({ merged: {} }) });

    expect(await flow.app.app.get(RunRetention).freeSettled()).toEqual([runKey]);

    expect(existsSync(join(flow.app.root, 'data', 'runs', runKey, 'agent-state'))).toBe(false);
    expect(files.names(runKey)).toEqual(['mockup.png']);
    expect(files.names(owner)).toEqual(['mockup.png']);
  });
});
