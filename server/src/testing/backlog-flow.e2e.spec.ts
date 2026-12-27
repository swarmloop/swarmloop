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

  it('merges every task once, closes both requirements and says the milestone is ready, with only the owner acting', async () => {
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
    // Both requirements are closed and the milestone is ready.
    expect((await backlogs().requirements(id)).map((requirement) => requirement.status)).toEqual(['closed', 'closed']);
    const events = await backlogs().events(id, 100);
    expect(events.filter((event) => event.kind === 'milestone-ready')).toHaveLength(1);
    // No person acted but the owner: the setup and the run of the milestone, and the only command is the start of each run.
    expect(events.filter((event) => event.kind === 'run-needs-person')).toEqual([]);
    const actions = events.filter((event) => event.kind === 'action').map((event) => event.facts);
    expect(actions.map((facts) => facts.action).sort()).toEqual([
      'add requirements',
      'add tasks',
      'create backlog',
      'propose milestone',
      'run milestone',
    ]);
    expect(new Set(actions.map((facts) => facts.who))).toEqual(new Set([OWNER]));
    expect(new Set(accepted)).toEqual(new Set(['start']));
  });

  it('starts a task that carries attachments with copies in the run, and both keep them after the run is freed', async () => {
    const flow = world.flow;
    const files = flow.app.app.get(AttachmentStore);
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addRequirements(OWNER, BACKLOG, 1, { texts: ['Orders can be placed'] });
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
        covers: ['M1.R1'],
        attachments: [mockup.id],
      },
    ]);
    await actions.runMilestone(OWNER, BACKLOG, 1);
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
