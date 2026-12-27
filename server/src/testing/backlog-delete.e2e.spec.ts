import { writeRunState } from '../history/run-state';
import { BacklogChatRepository } from '../history/backlog/chat.repository';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import {
  BACKLOG,
  OWNER,
  type FlowWorld,
  deliverRun,
  driveBacklog,
  setUpBacklog,
  startFlow,
} from './backlog-flow.spec-helpers';

const KEY = 'b03';
const ROUNDS = 40;

describe('deleting a backlog takes its runs, planner and rows away, and frees its name and repository', () => {
  let world: FlowWorld;

  beforeEach(async () => {
    world = await startFlow(KEY);
  });

  const backlogs = () => world.flow.app.app.get(BacklogRepository);
  const runs = () => world.flow.app.app.get(RunRepository);
  const documents = () => world.flow.app.app.get(DocumentRepository);
  const chat = () => world.flow.app.app.get(BacklogChatRepository);

  /** Passes and reconciler ticks until the backlog's row is gone: the owner's delete is resumed by each pass, and a failed step is tried again. */
  async function untilGone(): Promise<void> {
    for (let round = 0; round < ROUNDS; round += 1) {
      if ((await backlogs().storedBacklog(BACKLOG)) === null) return;
      await world.flow.backlog().scheduler.tick();
      await world.flow.tick();
    }
    throw new Error(`the backlog was not removed in ${ROUNDS} passes`);
  }

  it('removes merged runs, an epic with its part, a stopped run, planned tasks and the planner messages, then frees the name for a new backlog', async () => {
    const id = await setUpBacklog(world);
    await driveBacklog(world, id);
    const { actions } = world.flow.backlog();
    const planned = (slug: string) => ({
      id: slug,
      title: `Task ${slug}`,
      description: `Do ${slug}.`,
      repositories: ['demo'],
      files: [`src/${slug}.ts`],
      proof: [`${slug}.spec.ts`],
      milestone: 1,
      covers: ['M1.R1'],
    });
    await actions.addTasks(OWNER, BACKLOG, [planned('d'), planned('e'), planned('f')]);
    await chat().addPersonMessage(id, 'Keep it small.', 'message-1', []);
    // A planned task has no run key yet: its planned run is its key.
    const keyOf = async (slug: string) => (await backlogs().tasks(id)).find((task) => task.slug === slug)!.key;

    // Task d is split into subtasks: one part opened its merge request, and waits for the merge.
    const epicKey = await keyOf('d');
    const epic = (await runs().findRun(epicKey))!;
    await runs().change(epicKey, (run) => {
      run.epicAt = '2026-11-12T10:00:00.000Z';
    });
    await documents().putDocument(epic, 'subtasks', JSON.stringify([{ id: 'd', title: 'd', status: 'waiting' }]));
    const part = await runs().openSubtask('part-d', epic.id, 'd', OWNER);
    const iid = await deliverRun(world, 'd', part.key);
    // A person stopped the run of task e.
    const stoppedKey = await keyOf('e');
    await runs().change(stoppedKey, (run) => writeRunState(run, { status: 'stopped' }));
    // Every task has its run: the six runs are the merged, the epic, the stopped and the planned ones.
    const keys = (await backlogs().tasks(id)).map((task) => task.key);
    expect(keys).toHaveLength(6);
    for (const key of keys) expect(await runs().findRun(key)).not.toBeNull();
    expect((await runs().findRun(stoppedKey))?.status).toBe('stopped');

    await actions.deleteBacklog(OWNER, BACKLOG);
    await untilGone();

    expect(await backlogs().findBacklog(BACKLOG)).toBeNull();
    for (const key of keys) expect(await runs().findRun(key)).toBeNull();
    expect(await runs().findRun(part.key)).toBeNull();
    expect((await world.flow.host.readMergeRequest(world.project, iid)).state).toBe('closed');
    // The three merged requests stay merged: the removal merges nothing.
    expect(world.flow.host.merged.size).toBe(3);
    expect((await chat().lastMessages(id, 100)).messages).toEqual([]);

    await world.flow
      .backlog()
      .actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    const again = (await backlogs().findBacklog(BACKLOG))!.id as number;
    expect(await backlogs().tasks(again)).toEqual([]);
  });

  it('closes the open merge request of a run that waits for its merge, then removes the run', async () => {
    const id = await setUpBacklog(world);
    await world.flow.backlog().scheduler.tick();
    const started = (await backlogs().tasks(id)).find((task) => task.runKey !== null)!;
    const iid = await deliverRun(world, started.slug, started.runKey as string);

    await world.flow.backlog().actions.deleteBacklog(OWNER, BACKLOG);
    await untilGone();

    expect(await runs().findRun(started.runKey as string)).toBeNull();
    expect((await world.flow.host.readMergeRequest(world.project, iid)).state).toBe('closed');
    expect(world.flow.host.merged.size).toBe(0);
  });

  it('finishes the removal after the server restarts in the middle of it, and keeps the mark through the restart', async () => {
    const id = await setUpBacklog(world);
    await world.flow.backlog().scheduler.tick();
    await world.flow.backlog().actions.deleteBacklog(OWNER, BACKLOG);

    await world.flow.restart();

    expect(await backlogs().storedBacklog(BACKLOG)).toMatchObject({ deleting: true });
    await untilGone();
    expect(await backlogs().findBacklog(BACKLOG)).toBeNull();
    expect(await backlogs().tasks(id)).toEqual([]);
  });
});
