import 'reflect-metadata';
import { storeRun } from './store-run.spec-helpers';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { countQueries } from './query-count.spec-helpers';
import { attachmentsMount, briefMounts } from '../agent/launch/args';
import { AppConfig } from '../config/env/env';
import { AttachmentStore } from '../history/files/attachment-store';
import { attachmentsDir, root } from '../history/files/run-paths';
import { BacklogChatService } from '../api/backlogs/backlog-chat.service';
import { BacklogChatRepository } from '../history/backlog/chat.repository';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { CheckCommandRepository } from '../history/commands/check-command.repository';
import { CommandRepository } from '../history/commands/command.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { RuntimeModelsRepository } from '../history/catalogs/runtime-models.repository';
import { writeRunState } from '../history/run-state';
import { checkOutputPath } from '../core/output/check-output';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import { REASON } from '../contract/reasons/reason-words';
import type { BacklogTurnResult } from '../agent-result/definitions/backlog-turn';
import { remoteProject } from '../integrations/code-host/remote-project';
import { plannerChatKey } from '../pipeline/backlog/planner/chat-key';
import type { SessionState } from '../agent/limits/limits';
import { sessionHome } from '../history/accounts/session-group';
import { agentStateDir } from '../sandbox/launch/launch';
import { renderMergeRequest } from '../steps/merge-request/record';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness, setOrigin } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { git } from './runs.spec-helpers';
import { scriptedBacklogTurns } from './test-app-steps';

const KEY = 'b02';
const DEFAULT_BRANCH = `feature/${KEY}-ship-the-field`;
const OWNER = 'owner';
const BACKLOG = 'shop';
const REPOSITORIES = ['demo', 'api'];
const ROUNDS = 40;

const TASKS = [
  { id: 'a', repository: 'demo', covers: ['M1.R1'], depends: [] as string[] },
  { id: 'b', repository: 'api', covers: ['M1.R2'], depends: ['a'] },
].map((task) => ({
  id: task.id,
  title: `Task ${task.id}`,
  description: `Do ${task.id}.`,
  repositories: [task.repository],
  files: [`src/${task.id}.ts`],
  proof: [`${task.id}.spec.ts`],
  milestone: 1,
  covers: task.covers,
  depends: task.depends,
}));

describe('a backlog of two repositories is planned, run and accepted through the planner', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  let project: string;
  /** What each planner turn was launched with: its prompt, and the files mount its sandbox gets. */
  let launches: {
    prompt: string;
    instructions: string;
    mount: ReturnType<typeof attachmentsMount>;
    chatKey?: string;
    /** The session its chat held when the turn started. */
    stored: SessionState | null;
  }[];

  beforeEach(async () => {
    launches = [];
    const blocks = scriptedBacklogTurns({
      title: 'Ship the shop',
      goal: 'Customers can order.',
      requirements: ['Orders can be placed', 'Orders can be listed'],
      tasks: TASKS,
    });
    const scripted = blocks.run.bind(blocks);
    blocks.run = async (input) => {
      if (input.step === 'backlog-plan') {
        const config = flow.app.app.get(AppConfig);
        launches.push({
          prompt: input.prompt ?? '',
          instructions: input.instructions ?? '',
          mount: attachmentsMount(attachmentsDir(config, input.runKey ?? '')),
          chatKey: input.chatKey,
          stored: (await input.sessionFile?.read()) ?? null,
        });
      }
      return scripted(input);
    };
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      realImplement: false,
      realReview: false,
      blocks,
    });
    // The two checkouts share one origin, which the fake host reads and merges in.
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    git(flow.app.root, ['clone', url, 'api']);
    for (const name of REPOSITORIES) await setOrigin(flow.app, name, url);
    project = remoteProject(url).project;
    flow.host.defaultBranchPasses();
    flow.backlog();
    // The planner keeps its chat on a model whose context window the daily refresh stored.
    await flow.app.app
      .get(RuntimeModelsRepository)
      .saveTry(
        'claude',
        { contexts: JSON.stringify({ 'claude-opus-5-5': 1_000_000 }), failure: null },
        flow.app.clock.iso(),
      );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const backlogs = () => flow.app.app.get(BacklogRepository);
  const runs = () => flow.app.app.get(RunRepository);

  /** The work of a task's run, as its steps leave it: a branch with one commit, its merge request and a passing pipeline; the run is done. */
  async function deliver(slug: string, repository: string, runKey: string): Promise<void> {
    const run = (await runs().findRun(runKey))!;
    const clone = join(flow.app.root, repository);
    const tree = join(flow.app.root, 'worktrees', runKey, repository);
    const branch = `feature/${runKey}`;
    git(clone, ['fetch', 'origin']);
    mkdirSync(join(tree, '..'), { recursive: true });
    git(clone, ['worktree', 'add', '-b', branch, tree, `origin/${DEFAULT_BRANCH}`]);
    mkdirSync(join(tree, 'src'), { recursive: true });
    writeFileSync(join(tree, `src/${slug}.ts`), `export const ${slug} = '${runKey}';\n`);
    git(tree, ['add', `src/${slug}.ts`]);
    git(tree, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '-m', `feat: ${slug}`]);
    git(tree, ['push', 'origin', branch]);
    const sha = git(tree, ['rev-parse', 'HEAD']);
    flow.host.ci.pass(sha);
    const { record } = await flow.host.openMergeRequest({
      project,
      source: branch,
      target: DEFAULT_BRANCH,
      title: slug,
      summary: '',
      draft: false,
    });
    const documents = flow.app.app.get(DocumentRepository);
    await documents.putDocument(run, 'merge_request', renderMergeRequest([record]));
    await documents.putDocument(run, 'pipeline_ref', `project: ${project}\nref: ${branch}\nsha: ${sha}\n`);
    run.codeHost = 'gitlab';
    writeRunState(run, { status: 'done', currentStep: 'done' });
    await storeRun(runs(), run);
  }

  /** The brief file of a task in the planner chat's home. */
  function briefOf(backlogId: number, slug: string): string {
    const home = agentStateDir(
      root(flow.app.app.get(AppConfig)),
      plannerChatKey(backlogId),
      sessionHome('backlog-plan'),
    );
    return join(home, 'briefs', 'tasks', `${slug}.md`);
  }

  /**
   * Every pass: the scheduler starts and merges, and each run it started is delivered. The pass ends once the backlog
   * records the milestone ready: a merge's main reads pending until a later pass reads it green, so the milestone is
   * ready only after that pass, not at the merge.
   */
  async function drive(id: number): Promise<void> {
    const { scheduler } = flow.backlog();
    const delivered = new Set<string>();
    for (let round = 0; round < ROUNDS; round++) {
      await scheduler.tick();
      const events = await backlogs().events(id, 100);
      if (events.some((event) => event.kind === 'milestone-ready')) return;
      for (const task of await backlogs().tasks(id)) {
        if (task.runKey === null || delivered.has(task.runKey) || !(await runs().findRun(task.runKey))) continue;
        await deliver(task.slug, task.repositories[0], task.runKey);
        delivered.add(task.runKey);
      }
      await flow.tick();
    }
    throw new Error(`the milestone was not ready in ${ROUNDS} passes`);
  }

  it('proposes on a message, starts only on the owner, and accepts the milestone with no other person', async () => {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: REPOSITORIES, mergeMode: 'green' });
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;

    await flow.app.app.get(BacklogChatService).post(OWNER, BACKLOG, 'Plan the shop with orders.', 'first');
    await flow.app.settled();

    // The planner proposed the milestone, and nothing starts before the owner's start.
    expect((await backlogs().milestones(id)).map((milestone) => milestone.status)).toEqual(['proposed']);
    const chat = await flow.app.app.get(BacklogChatService).chat(BACKLOG);
    expect(chat.messages.map((message) => message.author)).toEqual(['person', 'planner']);
    expect(chat.lastTurn?.status).toBe('done');
    await flow.tick();
    expect((await backlogs().tasks(id)).map((task) => task.runKey)).toEqual([null, null]);

    await actions.runMilestone(OWNER, BACKLOG, 1);
    // The start of a task takes its brief file away; the task that waits for it keeps its own.
    expect([existsSync(briefOf(id, 'a')), existsSync(briefOf(id, 'b'))]).toEqual([true, true]);
    await flow.backlog().scheduler.tick();
    expect([existsSync(briefOf(id, 'a')), existsSync(briefOf(id, 'b'))]).toEqual([false, true]);
    await drive(id);
    await flow.app.settled();
    await flow.tick();

    const milestones = await backlogs().milestones(id);
    expect(milestones.map((milestone) => milestone.status)).toEqual(['accepted']);
    expect((await backlogs().requirements(id)).map((requirement) => requirement.status)).toEqual(['closed', 'closed']);
    const events = await backlogs().events(id, 100);
    expect(events.filter((event) => event.kind === 'run-needs-person')).toEqual([]);
    const records = events.filter((event) => event.kind === 'action').map((event) => event.facts);
    expect(new Set(records.map((facts) => facts.who))).toEqual(new Set([OWNER]));
    const accepted = records.find((facts) => facts.action === 'accept milestone');
    expect(accepted?.via).toBe('the planner');
    expect(records.filter((facts) => facts.via === 'the planner').map((facts) => facts.action)).toContain('add tasks');
    expect(await flow.app.app.get(BacklogChatRepository).turnsByStatus(['failed'])).toEqual([]);
  });

  it('gives a file sent with a message to the next planner turn, read only', async () => {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: REPOSITORIES, mergeMode: 'green' });
    const file = await flow.app.app.get(AttachmentStore).stage('mockup.png', Buffer.from('png'));
    const chat = flow.app.app.get(BacklogChatService);

    const sent = await chat.post(OWNER, BACKLOG, 'Plan the shop like this mockup.', 'with-file', [file.id]);
    await flow.app.settled();

    const shown = [{ ...file, path: '/files/backlog.1.messages/attachments/mockup.png' }];
    expect(sent.messages[0].attachments).toEqual(shown);
    expect((await chat.chat(BACKLOG)).messages[0].attachments).toEqual(shown);
    expect(launches).toHaveLength(1);
    expect(launches[0].prompt).toContain('Attachments:');
    expect(launches[0].prompt).toContain('mockup.png');
    expect(launches[0].mount).toMatchObject({ containerPath: '/work/brief/attachments', readonly: true });
  });

  it('runs two turns of one backlog on one chat: the second gets the changes, and both read the brief files', async () => {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: REPOSITORIES, mergeMode: 'green' });
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;
    const chat = flow.app.app.get(BacklogChatService);
    const kept = await backlogs().addDecision({
      backlogId: id,
      text: 'Keep it small',
      who: OWNER,
      createdAt: '2026-11-12T10:00:00Z',
      saidBy: 'person',
    });
    const old = await backlogs().addDecision({
      backlogId: id,
      text: 'Old rule',
      who: OWNER,
      createdAt: '2026-11-10T10:00:00Z',
      saidBy: null,
    });

    await chat.post(OWNER, BACKLOG, 'Plan the shop with orders.', 'first');
    await flow.app.settled();
    const [mount] = briefMounts(
      agentStateDir(root(flow.app.app.get(AppConfig)), plannerChatKey(id), sessionHome('backlog-plan')),
      'backlog-plan',
      [],
    );
    expect(readFileSync(join(mount.hostPath, 'old-decisions.md'), 'utf8')).toBe(
      `- #${old.id}: Old rule (${OWNER}, 2026-11-10T10:00:00Z)\n`,
    );
    await backlogs().endDecisions(id, { ids: [kept.id as number] }, 'replaced by Keep it tiny', '2026-11-11T10:00:00Z');
    expect(readFileSync(join(mount.hostPath, 'ended-decisions.md'), 'utf8')).toBe(
      `- #${kept.id}: Keep it small (ended: replaced by Keep it tiny)\n`,
    );

    rmSync(join(mount.hostPath, 'old-decisions.md'));
    const counted = await countQueries(flow.app.app, async () => {
      await chat.post(OWNER, BACKLOG, 'Thanks, carry on.', 'second');
      await flow.app.settled();
    });
    const overBudget = counted.findings
      .filter((found) => found.operation === 'planner turn')
      .flatMap((found) => found.findings)
      .filter((found) => found.rule === 'over budget');
    expect(overBudget).toEqual([]);
    expect(existsSync(join(mount.hostPath, 'old-decisions.md'))).toBe(true);

    expect(launches).toHaveLength(2);
    const [first, second] = launches;
    expect([first.chatKey, second.chatKey]).toEqual([plannerChatKey(id), plannerChatKey(id)]);
    expect(first.stored).toBeNull();
    expect(second.stored?.chatId).toBe('chat-backlog-plan');
    expect(first.instructions).toContain('You keep one chat for this backlog');
    expect(second.instructions).toBe(first.instructions);
    expect(first.prompt).not.toContain('You keep one chat for this backlog');
    expect(second.prompt).toContain('Thanks, carry on.');
    expect(second.prompt).toContain(`Ended decisions:\n- #${kept.id}: replaced by Keep it tiny`);
    expect(second.prompt).not.toContain('You keep one chat for this backlog');
    expect(mount).toMatchObject({ containerPath: '/work/brief', readonly: true });
    const briefFile = join(mount.hostPath, 'tasks', 'a.md');
    expect(existsSync(briefFile)).toBe(true);

    const task = (await backlogs().tasks(id)).find((item) => item.slug === 'a')!;
    await backlogs().saveTask({ ...task, description: 'A new brief of a.' });
    expect(readFileSync(briefFile, 'utf8')).toBe('A new brief of a.');
    await backlogs().addDecision({
      backlogId: id,
      text: 'Use Postgres',
      who: OWNER,
      createdAt: '2026-11-12T11:00:00Z',
    });
    expect(existsSync(join(mount.hostPath, 'decisions.md'))).toBe(false);

    writeFileSync(briefFile, 'left alone');
    await chat.post(OWNER, BACKLOG, 'One more thing.', 'third');
    await flow.app.settled();
    expect(readFileSync(briefFile, 'utf8')).toBe('left alone');

    await backlogs().deleteTask(task.id as number);
    expect(existsSync(briefFile)).toBe(false);
  });
});

describe('the planner acts on a run of its backlog that waits for a person', () => {
  const LINT_OUTPUT = 'src/a.ts: unused variable lintBroke';
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  /** The prompts of the planner turns, in order. */
  let prompts: string[];
  /** What the next turn answers, by its prompt; an empty turn when it answers nothing. */
  let answer: (prompt: string) => BacklogTurnResult;

  beforeEach(async () => {
    prompts = [];
    answer = () => ({ say: '', actions: [] });
    const blocks = new BlockAgentRunner();
    const base = blocks.run.bind(blocks);
    blocks.run = (input) => {
      if (input.step !== 'backlog-plan') return base(input);
      prompts.push(input.prompt ?? '');
      return new BlockAgentRunner({ 'backlog-plan': [{ block: answer(input.prompt ?? '') }] }).run(input);
    };
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      realImplement: false,
      realReview: false,
      blocks,
    });
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    await setOrigin(flow.app, 'demo', url);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** A started task `a` whose run is `blocked` at `step`; returns the backlog id and the run. */
  async function blockedTask(step: string) {
    const { actions, scheduler } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
    await actions.addRequirements(OWNER, BACKLOG, 1, { texts: ['Orders can be placed'] });
    await actions.addTasks(OWNER, BACKLOG, [{ ...TASKS[0], repositories: ['demo'], depends: [] }]);
    await actions.runMilestone(OWNER, BACKLOG, 1);
    const id = (await backlogs().findBacklog(BACKLOG))!.id as number;
    await scheduler.tick();
    const runKey = (await backlogs().tasks(id))[0].runKey as string;
    await flow.app.settled();
    const run = (await runs().findRun(runKey))!;
    writeRunState(run, {
      status: 'waiting',
      currentStep: step,
      reason: { code: REASON.loopLimit, message: 'checks ran 3 times (MAX_RETURNS)' },
    });
    await storeRun(runs(), run);
    return { id, run };
  }

  const backlogs = () => flow.app.app.get(BacklogRepository);
  const runs = () => flow.app.app.get(RunRepository);

  it('reads the output of the failed checks and replays the run from implement with an instruction', async () => {
    const { id, run } = await blockedTask('checks');
    await flow.app.app.get(CheckCommandRepository).add({
      runId: run.id,
      attemptId: 'att-1',
      repo: 'demo',
      command: 'npm run lint',
      name: 'lint',
      commandIndex: 0,
      status: 'failed',
      exitCode: 1,
    });
    const output = checkOutputPath(root(flow.app.app.get(AppConfig)), run.key, 'checks', 'att-1', 0);
    mkdirSync(join(output, '..'), { recursive: true });
    writeFileSync(output, LINT_OUTPUT);
    answer = (prompt) =>
      prompt.includes(LINT_OUTPUT)
        ? {
            say: 'The lint check failed; I replay implement.',
            actions: [
              {
                action: 'replay',
                run: run.key,
                step: 'implement',
                instruction: 'Remove the unused variable lintBroke.',
                reason: 'the lint check failed',
              },
            ],
          }
        : { say: '', actions: [] };

    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    expect(prompts[0]).toContain(LINT_OUTPUT);
    const refused = (await backlogs().events(id, 100)).filter((event) => event.kind === 'command-refused');
    expect(refused).toEqual([]);
    const replayed = (await runs().findRun(run.key))!;
    expect(replayed.prompt).toContain('Remove the unused variable lintBroke.');
    const instructions = await flow.app.app.get(DocumentRepository).latestBody(run.key, 'instructions:implement');
    expect(instructions).toBe('Remove the unused variable lintBroke.');
  });

  it("leaves a blocked part of an epic to the epic's planner: the backlog planner is not told of it and resumes nothing", async () => {
    const { run } = await blockedTask('implement');
    run.epicAt = '2026-01-01T00:00:00.000Z';
    writeRunState(run, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SUBTASK_BLOCKED, message: 'subtask a is blocked' },
    });
    await storeRun(runs(), run);
    await runs().openSubtask(`${run.key}-a`, run.id, 'a');
    const part = (await runs().findRun(`${run.key}-a`))!;
    writeRunState(part, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: REASON.loopLimit, message: 'checks ran 3 times (MAX_RETURNS)' },
    });
    await storeRun(runs(), part);
    answer = (prompt) =>
      prompt.includes(part.key)
        ? { say: 'I resume the part.', actions: [{ action: 'resume', run: part.key, reason: 'the part is blocked' }] }
        : { say: '', actions: [] };

    await flow.backlog().scheduler.tick();
    await flow.app.settled();

    // A part is held by its epic's planner: the backlog planner's turn never names it and no resume is sent for it.
    expect(prompts.some((prompt) => prompt.includes(part.key))).toBe(false);
    expect(await flow.app.app.get(CommandRepository).latestOfType(part.id, 'resume')).toBeNull();
    // Its stop waits in the epic's plan chat, once.
    const { entries } = await flow.app.app.get(PlanChatStore).read(run.key);
    expect(entries).toMatchObject([{ kind: 'stop', role: 'planner', link: part.key }]);
  });
});

describe('a message that comes while the planner works is answered in that turn', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  /** The prompts of the planner launches, in order. */
  let prompts: string[];

  beforeEach(async () => {
    prompts = [];
    const blocks = new BlockAgentRunner();
    const base = blocks.run.bind(blocks);
    blocks.run = async (input) => {
      if (input.step !== 'backlog-plan') return base(input);
      prompts.push(input.prompt ?? '');
      if (prompts.length === 1) {
        await flow.app.app.get(BacklogChatService).post(OWNER, BACKLOG, 'And add a search box.', 'second');
      }
      const say = prompts.length === 1 ? 'First answer.' : 'Both answered.';
      return new BlockAgentRunner({ 'backlog-plan': [{ block: { say, actions: [] } }] }).run(input);
    };
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      realImplement: false,
      realReview: false,
      blocks,
    });
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    await setOrigin(flow.app, 'demo', url);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  it('gives the message to the running turn in one follow-up and applies the answer to it', async () => {
    await flow.backlog().actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    const chat = flow.app.app.get(BacklogChatService);

    await chat.post(OWNER, BACKLOG, 'Plan the shop.', 'first');
    await flow.app.settled();

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('And add a search box.');
    const shown = await chat.chat(BACKLOG);
    expect(shown.lastTurn?.status).toBe('done');
    expect(shown.messages.map((message) => [message.author, message.text, message.state])).toEqual([
      ['person', 'Plan the shop.', 'answered'],
      ['person', 'And add a search box.', 'answered'],
      ['planner', 'Both answered.', undefined],
    ]);
  });
});

describe('a task a person changes while the planner works is not overwritten by the planner', () => {
  let flow: Awaited<ReturnType<typeof createFlowHarness>>;
  /** The prompts of the planner launches, in order. */
  let prompts: string[];

  beforeEach(async () => {
    prompts = [];
    const blocks = new BlockAgentRunner();
    const base = blocks.run.bind(blocks);
    blocks.run = async (input) => {
      if (input.step !== 'backlog-plan') return base(input);
      prompts.push(input.prompt ?? '');
      if (prompts.length === 1) {
        await flow.backlog().actions.changeTask(OWNER, BACKLOG, 'a', { title: 'By the person', expectedRevision: 0 });
      }
      // The first answer names the revision the brief showed; the one after the refusal names the fresh one.
      const revision = prompts.length === 1 ? 0 : 1;
      const change = { action: 'changeTask', task: 'a', revision, description: 'By the planner.' };
      return new BlockAgentRunner({
        'backlog-plan': [{ block: { say: `Answer ${prompts.length}.`, actions: [change] } }],
      }).run(input);
    };
    flow = await createFlowHarness(KEY, {
      env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
      realImplement: false,
      realReview: false,
      blocks,
    });
    const url = `file://${join(flow.app.root, 'demo.git')}`;
    await setOrigin(flow.app, 'demo', url);
    remoteProject(url);
    flow.host.defaultBranchPasses();
  });

  it("refuses the planner's change of the task with the task as it is now, and applies the one made on it", async () => {
    const { actions } = flow.backlog();
    await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
    await actions.addTasks(OWNER, BACKLOG, [
      { id: 'a', title: 'Task a', description: 'Do a.', repositories: ['demo'], files: ['src/a.ts'] },
    ]);

    await flow.app.app.get(BacklogChatService).post(OWNER, BACKLOG, 'Tidy task a.', 'first');
    await flow.app.settled();

    const refused = prompts.findIndex((prompt) => prompt.includes('a changed since it was read'));
    expect(refused).toBeGreaterThan(0);
    expect(prompts[refused]).toContain('title: By the person');
    const [stored] = await flow.app.app
      .get(BacklogRepository)
      .tasks(((await flow.app.app.get(BacklogRepository).findBacklog(BACKLOG)) as { id: number }).id);
    expect(stored).toMatchObject({ title: 'By the person', description: 'By the planner.', revision: 2 });
  });
});
