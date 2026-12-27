import { existsSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { AppConfig } from '../config/env/env';
import { runFolder } from '../core/files/run-folder';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { backlogMessageKey } from '../history/backlog/message-key';
import { AttachmentStore } from '../history/files/attachment-store';
import { root } from '../history/files/run-paths';
import { TOTAL_NUMBERS, snake } from '../history/kept-figures/figure-writes';
import { DocumentRepository } from '../history/documents/document.repository';
import { writeRunState } from '../history/run-state';
import { RunRepository } from '../history/runs/run.repository';
import { FlakyTestEntity } from '../history/stats/flaky-test.entity';
import { plannerChatKey } from '../pipeline/backlog/planner/chat-key';
import { CommandService } from '../pipeline/commands/command.service';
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

const KEY = 'b03';
const OTHER = 'blog';
const ROUNDS = 40;
/** A host outage that lasts for the whole delete, on the injected clock. */
const OUTAGE = 24 * 60 * 60 * 1000;

describe('deleting a backlog takes its runs, planner and rows away, and frees its name and repository', () => {
  let world: FlowWorld;

  beforeEach(async () => {
    world = await startFlow(KEY);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const backlogs = () => world.flow.app.app.get(BacklogRepository);
  const runs = () => world.flow.app.app.get(RunRepository);
  const documents = () => world.flow.app.app.get(DocumentRepository);
  const chat = () => world.flow.app.app.get(BacklogChatService);
  const files = () => world.flow.app.app.get(AttachmentStore);
  const data = () => world.flow.app.app.get(DataSource);
  const folderOf = (key: string) => runFolder(root(world.flow.app.app.get(AppConfig)), key);
  const worktreeOf = (key: string) => join(root(world.flow.app.app.get(AppConfig)), 'worktrees', key);
  /** The branches of the origin repository, which a delete leaves as they are. */
  const branchesOf = () =>
    git(join(world.flow.app.root, 'demo.git'), ['for-each-ref', '--format=%(refname)', 'refs/heads']);

  /** Passes and reconciler ticks until the backlog's row is gone: the owner's delete is resumed by each pass, and a failed step is tried again. */
  async function untilGone(): Promise<void> {
    for (let round = 0; round < ROUNDS; round += 1) {
      if ((await backlogs().storedBacklog(BACKLOG)) === null) return;
      await world.flow.backlog().scheduler.tick();
      await world.flow.tick();
    }
    throw new Error(`the backlog was not removed in ${ROUNDS} passes`);
  }

  /** The figures of a scope as its totals row holds them; a scope with no row holds zeros. */
  async function totalsOf(scope: string): Promise<Record<string, number>> {
    const [row] = await data().query(
      `SELECT ${TOTAL_NUMBERS.map((name) => `${snake(name)} AS "${name}"`).join(', ')} FROM figure_totals WHERE scope = $1`,
      [scope],
    );
    return Object.fromEntries(TOTAL_NUMBERS.map((name) => [name, Number(row?.[name] ?? 0)]));
  }

  /** The table columns of text, or of varchar, that hold one of the values: the keys are varchar in the schema. */
  async function holding(values: string[]): Promise<string[]> {
    const columns: { table_name: string; column_name: string }[] = await data().query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type IN ('text', 'character varying')`,
    );
    const held: string[] = [];
    for (const { table_name, column_name } of columns) {
      const hit = await data().query(`SELECT 1 FROM "${table_name}" WHERE "${column_name}" = ANY($1) LIMIT 1`, [
        values,
      ]);
      if (hit.length > 0) held.push(`${table_name}.${column_name}`);
    }
    return held;
  }

  /** The tables that hold rows of a backlog by its id, its own row included. */
  async function tablesWithBacklog(id: number): Promise<string[]> {
    const tables: { table_name: string }[] = await data().query(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'backlog_id'`,
    );
    const held: string[] = [];
    for (const { table_name } of tables) {
      const hit = await data().query(`SELECT 1 FROM "${table_name}" WHERE backlog_id = $1 LIMIT 1`, [id]);
      if (hit.length > 0) held.push(table_name);
    }
    if ((await data().query('SELECT 1 FROM backlogs WHERE id = $1', [id])).length > 0) held.push('backlogs');
    return held;
  }

  /** The keys whose folder or worktree under the data root is still on disk. */
  function foldersLeft(keys: string[]): string[] {
    return keys.filter((key) => existsSync(folderOf(key)) || existsSync(worktreeOf(key)));
  }

  /** The rows a query reads, each as JSON text, sorted, so two reads of the same rows are equal. */
  async function jsonRows(sql: string, params: unknown[]): Promise<string[]> {
    const found: { row: string }[] = await data().query(sql, params);
    return found.map((entry) => entry.row).sort();
  }

  /**
   * The rows of every table that keys a row by a run, in a run_id, run_key or owner_key column, by the run's id or its key.
   * Each table column gives its rows, so a leftover shows in the column it sits in.
   */
  async function runRowsOf(held: { id: number; key: string }[]): Promise<Record<string, string[]>> {
    const columns: { table_name: string; column_name: string }[] = await data().query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('run_id', 'run_key', 'owner_key')`,
    );
    const rows: Record<string, string[]> = {};
    for (const { id, key } of held) {
      for (const { table_name, column_name } of columns) {
        const name = `${table_name}.${column_name}`;
        const found = await jsonRows(
          `SELECT row_to_json(t)::text AS row FROM "${table_name}" t WHERE "${column_name}"::text = ANY($1)`,
          [[String(id), key]],
        );
        rows[name] = [...(rows[name] ?? []), ...found];
      }
    }
    return rows;
  }

  /**
   * What a backlog keeps, read the same way before and after another backlog's delete: its rows by its id in every table,
   * its backlog row, its requirements, its figure scopes, its attachments, the rows of its runs, and the folders and
   * worktrees of its runs and its planner.
   */
  async function keptBy(id: number, runKeys: string[]) {
    const tables: { table_name: string }[] = await data().query(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'backlog_id'`,
    );
    const rows: Record<string, string[]> = {};
    for (const { table_name } of tables) {
      rows[table_name] = await jsonRows(
        `SELECT row_to_json(t)::text AS row FROM "${table_name}" t WHERE backlog_id = $1`,
        [id],
      );
    }
    const milestones: { id: number }[] = await data().query('SELECT id FROM backlog_milestones WHERE backlog_id = $1', [
      id,
    ]);
    const scopes = [`backlog:${id}`, `items:${id}`, ...milestones.map((milestone) => `milestone:${milestone.id}`)];
    const turnKeys = await backlogs().turnKeys(id);
    const held = await Promise.all(runKeys.map(async (key) => ({ id: (await runs().findRun(key))!.id, key })));
    return {
      rows,
      runRows: await runRowsOf(held),
      backlog: await jsonRows('SELECT row_to_json(b)::text AS row FROM backlogs b WHERE id = $1', [id]),
      requirements: await jsonRows(
        `SELECT row_to_json(r)::text AS row FROM backlog_requirements r
          WHERE milestone_id IN (SELECT id FROM backlog_milestones WHERE backlog_id = $1)`,
        [id],
      ),
      totals: await jsonRows('SELECT row_to_json(f)::text AS row FROM figure_totals f WHERE scope = ANY($1)', [scopes]),
      attachments: files().names(backlogMessageKey(id)),
      folders: [...runKeys, ...turnKeys, plannerChatKey(id), backlogMessageKey(id)].filter((key) =>
        existsSync(folderOf(key)),
      ),
      worktrees: runKeys.filter((key) => existsSync(worktreeOf(key))),
    };
  }

  it('removes merged runs, an epic with its part, a stopped run, planned tasks, the planner turn and its chat, then frees the name, keeps every open merge request open and writes nothing to the code host, and leaves a second backlog of the same repository as it was', async () => {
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
    // The second backlog of the same repository, with one task started: its run has a folder the delete must not touch.
    await actions.createBacklog(OWNER, { name: OTHER, repositories: ['demo'], mergeMode: 'green' });
    await actions.proposeMilestone(OWNER, OTHER, { title: 'Ship the blog', goal: 'Readers can read.' });
    await actions.addRequirements(OWNER, OTHER, 1, { texts: ['Posts can be read'] });
    await actions.addTasks(OWNER, OTHER, [
      {
        id: 'a',
        title: 'Task a',
        description: 'Do a.',
        repositories: ['demo'],
        files: [FILES.a],
        proof: ['a.spec.ts'],
        milestone: 1,
        covers: ['M1.R1'],
      },
    ]);
    await actions.runMilestone(OWNER, OTHER, 1);
    await world.flow.backlog().scheduler.tick();
    const other = (await backlogs().findBacklog(OTHER))!.id as number;
    const otherRun = (await backlogs().tasks(other))[0].runKey as string;
    // The run of the second backlog is delivered and the backlog paused, so no pass moves its rows or folders meanwhile.
    await deliverRun(world, 'a', otherRun);
    await backlogs().saveBacklog({ ...(await backlogs().findBacklog(OTHER))!, paused: true });
    const kept = await keptBy(other, [otherRun]);
    expect(kept.folders).toContain(otherRun);
    expect(kept.worktrees).toEqual([otherRun]);
    expect(Object.values(kept.runRows).flat()).not.toEqual([]);

    // Task d is split into subtasks: one part opened its merge request, and waits for the merge.
    const keyOf = async (slug: string) => (await backlogs().tasks(id)).find((task) => task.slug === slug)!.key;
    const epicKey = await keyOf('d');
    const epic = (await runs().findRun(epicKey))!;
    await runs().change(epicKey, (run) => {
      run.epicAt = '2026-11-12T10:00:00.000Z';
    });
    await documents().putDocument(epic, 'subtasks', JSON.stringify([{ id: 'd', title: 'd', status: 'waiting' }]));
    const part = await runs().openSubtask('part-d', epic.id, 'd', OWNER);
    const iid = await deliverRun(world, 'd', part.key);
    // The run of task e has an open merge request, and a person stopped it.
    const stoppedKey = await keyOf('e');
    const stoppedIid = await deliverRun(world, 'e', stoppedKey);
    await runs().change(stoppedKey, (run) => writeRunState(run, { status: 'stopped' }));
    // A planner turn of the backlog, with a person's message that carries an attachment.
    const mockup = await files().stage('mockup.png', Buffer.from('png'));
    await chat().post(OWNER, BACKLOG, 'Keep it small.', 'message-1', [mockup.id]);
    await world.flow.app.settled();
    // A test that flaked on a run of the backlog: its record goes with the run.
    const [merged] = (await backlogs().tasks(id)).filter((task) => task.status === 'merged');
    await data().manager.insert(FlakyTestEntity, {
      runId: merged.key,
      project: world.project,
      repository: 'demo',
      test: 'a flaky check',
      ref: 'main',
      seed: null,
      failedLog: 'failed',
      passedLog: 'passed',
      createdAt: world.flow.app.clock.iso(),
    });

    // Every task has its run: the six runs are the merged, the epic, the stopped and the planned ones.
    const keys = (await backlogs().tasks(id)).map((task) => task.key);
    expect(keys).toHaveLength(6);
    for (const key of keys) expect(await runs().findRun(key)).not.toBeNull();
    expect((await runs().findRun(stoppedKey))?.status).toBe('stopped');
    const runKeys = [...keys, part.key];
    const turnKeys = await backlogs().turnKeys(id);
    expect(turnKeys).not.toEqual([]);
    expect(files().names(backlogMessageKey(id))).toEqual(['mockup.png']);
    const milestoneScopes = (await data().query('SELECT id FROM backlog_milestones WHERE backlog_id = $1', [id])).map(
      (row: { id: number }) => `milestone:${row.id}`,
    );
    const values = [
      ...runKeys,
      ...turnKeys,
      plannerChatKey(id),
      backlogMessageKey(id),
      `backlog:${id}`,
      `items:${id}`,
      ...milestoneScopes,
    ];
    expect(await holding(values)).not.toEqual([]);
    const allBefore = await totalsOf('all');
    const shopBefore = await totalsOf(`backlog:${id}`);
    const deleted = await Promise.all(runKeys.map(async (key) => (await runs().findRun(key))!));
    expect(Object.values(await runRowsOf(deleted)).flat()).not.toEqual([]);

    await actions.deleteBacklog(OWNER, BACKLOG);
    const writes = [...world.flow.host.writes];
    const branches = branchesOf();
    await untilGone();

    expect(await backlogs().findBacklog(BACKLOG)).toBeNull();
    for (const key of runKeys) expect(await runs().findRun(key)).toBeNull();
    // The open requests of the epic's part and of the stopped run stay open: the delete closes none.
    expect((await world.flow.host.readMergeRequest(world.project, iid)).state).toBe('open');
    expect((await world.flow.host.readMergeRequest(world.project, stoppedIid)).state).toBe('open');
    // The three merged requests stay merged: the removal merges nothing.
    expect(world.flow.host.merged.size).toBe(3);
    // Nothing is written to the code host or to git after the delete was asked.
    expect(world.flow.host.writes).toEqual(writes);
    expect(branchesOf()).toEqual(branches);
    // No table holds the backlog's id, a run key, a turn, its chat or its messages, and no folder of them is left.
    expect(await holding(values)).toEqual([]);
    expect(await tablesWithBacklog(id)).toEqual([]);
    expect(foldersLeft([...runKeys, ...turnKeys, plannerChatKey(id), backlogMessageKey(id)])).toEqual([]);
    expect(Object.values(await runRowsOf(deleted)).flat()).toEqual([]);
    expect(files().names(backlogMessageKey(id))).toEqual([]);
    // The totals are those of the same history without the backlog: all of it less what the backlog held.
    const allAfter = await totalsOf('all');
    for (const name of TOTAL_NUMBERS) expect(allAfter[name]).toBeCloseTo(allBefore[name] - shopBefore[name], 6);
    // The second backlog keeps its rows, its requirements, its totals, its attachments and its folders.
    expect(await keptBy(other, [otherRun])).toEqual(kept);

    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    const again = (await backlogs().findBacklog(BACKLOG))!.id as number;
    expect(await backlogs().tasks(again)).toEqual([]);
  });

  it('removes a run that waits for its merge while the code host is down, and leaves its open merge request open once the host answers', async () => {
    const id = await setUpBacklog(world);
    await world.flow.backlog().scheduler.tick();
    const started = (await backlogs().tasks(id)).find((task) => task.runKey !== null)!;
    const iid = await deliverRun(world, started.slug, started.runKey as string);
    const writes = [...world.flow.host.writes];
    world.flow.host.hostDown(OUTAGE);

    await world.flow.backlog().actions.deleteBacklog(OWNER, BACKLOG);
    await untilGone();

    expect(await runs().findRun(started.runKey as string)).toBeNull();
    world.flow.host.hostDown(0);
    expect((await world.flow.host.readMergeRequest(world.project, iid)).state).toBe('open');
    expect(world.flow.host.merged.size).toBe(0);
    expect(world.flow.host.writes).toEqual(writes);
  });

  it('finishes the removal after the server restarts once a run is removed and before the purge, and keeps the mark through the restart', async () => {
    const id = await setUpBacklog(world);
    await driveBacklog(world, id);
    const runKeys = (await backlogs().tasks(id)).map((task) => task.key);
    // The second removal of the delete fails once: the first run is removed, and the attempt ends there.
    const commands = world.flow.app.app.get(CommandService);
    const submit = commands.submit.bind(commands);
    let removes = 0;
    jest.spyOn(commands, 'submit').mockImplementation((type, key, payload, options) => {
      if (type === 'remove' && removes++ === 1) return Promise.reject(new Error('the code host does not answer'));
      return submit(type, key, payload, options);
    });

    await world.flow.backlog().actions.deleteBacklog(OWNER, BACKLOG);
    await world.flow.backlog().scheduler.tick();
    await world.flow.app.settled();

    const left = await Promise.all(runKeys.map((key) => runs().findRun(key)));
    expect(left.filter((run) => run === null)).toHaveLength(1);
    expect(await backlogs().storedBacklog(BACKLOG)).toMatchObject({ deleting: true });

    await world.flow.restart();

    expect(await backlogs().storedBacklog(BACKLOG)).toMatchObject({ deleting: true });
    await untilGone();
    expect(await backlogs().findBacklog(BACKLOG)).toBeNull();
    expect(await backlogs().tasks(id)).toEqual([]);
  });
});
