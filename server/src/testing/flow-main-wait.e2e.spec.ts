import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { REASON } from '../contract/reasons/reason-words';
import { BacklogActions } from '../pipeline/backlog/actions/actions';
import { AppConfig } from '../config/env/env';
import { MAIN_FAILED_JOB_FILE } from '../core/files/brief-folders';
import { attachmentsDir } from '../history/files/run-paths';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { writeRunState } from '../history/run-state';
import { PlannerRunPort } from '../pipeline/backlog/planner/run-port';
import { bootEpicFlow, epicMainKit, KEY, requirements, task } from './flow-epic-main.spec-helpers';
import { checkDocker } from './check-docker.spec-helpers';
import { BlockAgentRunner } from './result-answer';
import { save } from './runs.spec-helpers';
import { storeRun } from './store-run.spec-helpers';

const HELD = { code: REASON.waitsForMain, message: 'waits for a green main of demo' };

describe('a run that waits for the fix of main is rebased and resumed once the fix merged', () => {
  let flow: Awaited<ReturnType<typeof bootEpicFlow>>;
  let sent: { type: string; key: string }[];
  const docker = checkDocker(() => 0);
  const kit = epicMainKit(() => flow);
  const { runs, documents, isIn, landOnMain, backlogPass, settleAll, stateOf, childKey, treeOf, seedEpic, ask } = kit;

  const boot = async (blocks?: BlockAgentRunner) => {
    sent = [];
    flow = await bootEpicFlow(sent, docker, undefined, blocks, false);
    // A main with no pipeline reads as no CI and passes; the wait needs a main whose pipeline fails.
    flow.host.ci.failBranch('main', 'main is red');
  };
  /** An open task that fixes the main of demo, next to the task of the run the backlog was seeded with. */
  const addFixTask = async () => {
    const backlogs = flow.app.app.get(BacklogRepository);
    const [backlog] = await backlogs.listBacklogs();
    const [runTask] = await backlogs.tasks(backlog.id as number);
    return backlogs.saveTask({
      ...runTask,
      id: undefined,
      key: undefined,
      slug: 'fix',
      runKey: null,
      fixesMain: 'demo',
      position: 2,
    });
  };
  /** A task that the run's task depends on and that fixes nothing of main: the run's task gains a dependency. */
  const addDependency = async () => {
    const backlogs = flow.app.app.get(BacklogRepository);
    const [backlog] = await backlogs.listBacklogs();
    const [runTask] = await backlogs.tasks(backlog.id as number);
    const dependency = await backlogs.saveTask({
      ...runTask,
      id: undefined,
      key: undefined,
      slug: 'fix',
      runKey: null,
      position: 2,
    });
    await backlogs.saveTask({ ...runTask, depends: ['fix'] });
    return dependency;
  };
  const mergeFix = (fix: Awaited<ReturnType<typeof addFixTask>>) =>
    flow.app.app.get(BacklogRepository).saveTask({ ...fix, status: 'merged' });
  const rebaseKeys = () => sent.filter((command) => command.type === 'rebase').map((command) => command.key);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('wakes a run on main: it waits for the task that fixes main, then is rebased onto main and resumed while main still reads red, with no person', async () => {
    await boot();
    const run = await save(runs(), KEY, 'implement', 'waiting');
    run.projects = 'demo\n';
    run.codeHost = 'gitlab';
    writeRunState(run, { status: 'waiting', currentStep: 'implement', reason: HELD });
    await storeRun(runs(), run);
    await documents().putDocument(run, 'requirements', requirements);
    await documents().putDocument(run, 'repos', 'demo\n');
    await kit.seedBacklog();
    const fix = await addFixTask();
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');

    await backlogPass();
    expect(rebaseKeys()).toEqual([]);
    expect(await stateOf(KEY)).toMatchObject({ state: 'waiting', reason: { code: REASON.waitsForMain } });

    // Main's CI is still red: the merge of the fix is what wakes the run.
    await mergeFix(fix);
    await backlogPass();
    await settleAll();

    expect(rebaseKeys()).toEqual([KEY]);
    expect(isIn(flow.tree, head)).toBe(true);
    expect((await stateOf(KEY)).reason?.code).not.toBe(REASON.waitsForMain);
    expect(sent.every((command) => ['rebase', 'resume'].includes(command.type))).toBe(true);
  });

  it("starts the task that fixes a red main beside a started task that shares its files, with main's failed job log in its run's files", async () => {
    await boot();
    // The fake CI lists no job of a workflow: its failed job of main is one, as the code host lists it.
    const readPipeline = flow.host.readBranchPipeline.bind(flow.host);
    const failedJob = { id: 1, name: 'test', status: 'failed', url: '', workflow: true } as never;
    jest.spyOn(flow.host, 'readBranchPipeline').mockImplementation(async (ref) => {
      const read = await readPipeline(ref);
      return { ...read, snapshot: read.snapshot && { ...read.snapshot, checks: [failedJob] } };
    });
    const run = await save(runs(), KEY, 'implement', 'waiting');
    run.projects = 'demo\n';
    run.codeHost = 'gitlab';
    writeRunState(run, { status: 'waiting', currentStep: 'implement', reason: HELD });
    await storeRun(runs(), run);
    await documents().putDocument(run, 'requirements', requirements);
    await documents().putDocument(run, 'repos', 'demo\n');
    await kit.seedBacklog();
    const backlogs = flow.app.app.get(BacklogRepository);
    const [backlog] = await backlogs.listBacklogs();
    const [started] = await backlogs.tasks(backlog.id as number);
    await backlogs.saveTask({ ...started, files: ['src/'] });

    // The planner adds the fix through the actions, which chain every task by its files.
    await flow.app.app.get(BacklogActions).addTasks('ada', 'shop', [
      {
        id: 'fix',
        title: 'Fix main',
        description: 'Main is red: fix it.',
        repositories: ['demo'],
        milestone: 1,
        files: ['src/'],
        fixesMain: 'demo',
      },
    ]);
    const fix = (await backlogs.tasks(backlog.id as number)).find((task) => task.slug === 'fix')!;
    await backlogPass();

    expect(fix.depends).not.toContain('epic');
    expect(sent).toContainEqual({ type: 'start', key: fix.key });
    expect(readFileSync(join(attachmentsDir(flow.app.app.get(AppConfig), fix.key), MAIN_FAILED_JOB_FILE), 'utf8')).toBe(
      'main is red',
    );
    await flow.app.settled();
  });

  it('wakes an epic whose part waits for the fix of main once the fix merged while main still reads red, and moves the part and resumes it', async () => {
    await boot();
    await seedEpic([task('a')]);
    const part = (await runs().findRun(childKey('a')))!;
    writeRunState(part, { status: 'waiting', currentStep: 'checks', reason: HELD });
    await storeRun(runs(), part);
    const epic = (await runs().findRun(KEY))!;
    writeRunState(epic, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: 'SUBTASK_WAITING', message: 'a subtask waits' },
    });
    await storeRun(runs(), epic);
    const fix = await addFixTask();
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');

    await backlogPass();
    expect(rebaseKeys()).toEqual([]);

    // Main's CI is still red: the merge of the fix is what wakes the epic and its part.
    await mergeFix(fix);
    await backlogPass();
    await settleAll();

    expect(isIn(flow.tree, head)).toBe(true);
    expect(isIn(treeOf('a'), head)).toBe(true);
    expect(rebaseKeys()[0]).toBe(KEY);
    expect(rebaseKeys()).toContain(childKey('a'));
    // The part does not keep its wait: the move resumes it on the tree that has main.
    expect(flow.launched).toContain(childKey('a'));
    expect(sent.every((command) => ['rebase', 'resume'].includes(command.type))).toBe(true);
  });

  it('holds an epic whose part question the backlog planner answered under a red main; the main move moves the part with its wait kept and the answer reaches it', async () => {
    await boot(new BlockAgentRunner({ plan: [{ block: { escalate: 'The owner must decide.' } }] }));
    await seedEpic([task('a')]);
    await ask('a');
    await kit.handUpQuestion();
    expect((await stateOf(KEY)).reason?.code).toBe('SUBTASKS_RUNNING');
    expect((await stateOf(childKey('a'))).reason?.code).toBe('ASKS_PLANNER');
    const fix = await addFixTask();

    await flow.app.app
      .get(PlannerRunPort)
      .send(
        { type: 'answer', run: KEY, answers: [{ body: 'Ids are numbers.' }], source: 'planner' },
        'ada',
        'turn-1-action-0',
      );
    await settleAll();

    expect(await stateOf(KEY)).toMatchObject({ state: 'waiting', reason: { code: REASON.waitsForMain } });
    expect(await kit.waitingKept('a')).toEqual({ state: 'waiting', step: 'research', started: false });
    expect(rebaseKeys()).toEqual([]);

    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');
    flow.host.defaultBranchPasses();
    await mergeFix(fix);
    await backlogPass();
    await settleAll();

    expect(rebaseKeys()[0]).toBe(KEY);
    expect(isIn(flow.tree, head)).toBe(true);
    expect(isIn(treeOf('a'), head)).toBe(true);
    expect(await documents().latestBody(childKey('a'), 'answers')).toContain('Ids are numbers.');
    expect(flow.launched).toContain(childKey('a'));
    // After the planner's answer nothing but the server's own commands reach the epic and its part.
    expect(sent.filter((command) => command.key.startsWith(KEY)).map((c) => `${c.type} ${c.key}`)).toEqual([
      `answer ${KEY}`,
      `rebase ${KEY}`,
      `rebase ${childKey('a')}`,
      `answer ${childKey('a')}`,
    ]);
    expect((await stateOf(KEY)).reason?.code).not.toBe(REASON.waitsForMain);
  });

  it('holds a run that waits on a person when its task gains a dependency, then rebases and resumes it once the dependency merged, with no person', async () => {
    await boot();
    flow.host.defaultBranchPasses();
    const run = await save(runs(), KEY, 'implement', 'waiting');
    run.projects = 'demo\n';
    run.codeHost = 'gitlab';
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: 'GIT_RULES', message: 'the push was refused' },
    });
    await storeRun(runs(), run);
    await documents().putDocument(run, 'requirements', requirements);
    await documents().putDocument(run, 'repos', 'demo\n');
    await kit.seedBacklog();
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');

    await backlogPass();
    expect((await stateOf(KEY)).reason?.code).toBe('GIT_RULES');

    const dependency = await addDependency();
    await backlogPass();
    expect(await stateOf(KEY)).toMatchObject({
      state: 'waiting',
      reason: { code: REASON.waitsForMain, on: 'run' },
    });
    expect(rebaseKeys()).toEqual([]);

    await mergeFix(dependency);
    await backlogPass();
    await settleAll();

    expect(rebaseKeys()).toEqual([KEY]);
    expect(isIn(flow.tree, head)).toBe(true);
    expect((await stateOf(KEY)).reason?.code).not.toBe(REASON.waitsForMain);
  });

  it('holds an epic that a failed part blocked when its task gains a dependency, and resumes the part and rebases the epic once the dependency merged', async () => {
    await boot();
    flow.host.defaultBranchPasses();
    await seedEpic([task('a')]);
    const part = (await runs().findRun(childKey('a')))!;
    writeRunState(part, {
      status: 'failed',
      currentStep: 'checks',
      reason: { code: 'CHECK_FAILED', message: 'the checks failed' },
    });
    await storeRun(runs(), part);
    const epic = (await runs().findRun(KEY))!;
    writeRunState(epic, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: 'SUBTASK_BLOCKED', message: 'a subtask is blocked' },
    });
    await storeRun(runs(), epic);
    const dependency = await addDependency();
    const head = landOnMain('src/fix.ts', 'export const fix = 1;\n');

    await backlogPass();
    expect(await stateOf(KEY)).toMatchObject({
      state: 'waiting',
      reason: { code: REASON.waitsForMain, on: 'run' },
    });
    expect(sent.filter((command) => command.type === 'resume')).toEqual([]);

    await mergeFix(dependency);
    await backlogPass();
    await settleAll();

    expect(sent.filter((command) => command.type === 'resume').map((command) => command.key)).toContain(childKey('a'));
    await backlogPass();
    await settleAll();
    expect(rebaseKeys()[0]).toBe(KEY);
    expect(isIn(flow.tree, head)).toBe(true);
    expect((await stateOf(KEY)).reason?.code).not.toBe(REASON.waitsForMain);
  });
});
