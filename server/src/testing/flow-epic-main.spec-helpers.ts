import { seedSession } from './memory-agent-steps';
import { AgentStepRepository } from '../history/visits/agent-step.repository';
import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { agentFor } from '../config/agents/agents';
import { AppConfig } from '../config/env/env';
import { ERROR_CODES } from '../contract/reasons/error-codes';
import type { StepName } from '../contract/steps/steps';
import type { Subtask } from '../contract/steps/subtask';
import { branchName, summaryForBranch } from '../git/naming/git-names';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import { RunRepository } from '../history/runs/run.repository';
import { storedState, writeRunState } from '../history/run-state';
import { CommandService } from '../pipeline/commands/command.service';
import { agentStateDir } from '../sandbox/launch/launch';
import { handoffText } from '../steps/shared/visits/handoff';
import type { checkDocker } from './check-docker.spec-helpers';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness, setOrigin } from './flow-harness';
import { BlockAgentRunner } from './result-answer';
import { git, save } from './runs.spec-helpers';
import { storeRun } from './store-run.spec-helpers';
import { waitOrFail } from '../contract/states/waits';
import { gate } from '../core/runtime/background-work.spec-helpers';
import { StartGate } from '../pipeline/commands/start-gate';
import { SubtaskPort } from '../pipeline/subtasks/port';
import { PipelineService } from '../pipeline/pipeline.service';
import { RunMoves } from '../steps/shared/base-moves/run-moves';
import { RunRebase } from '../steps/run-rebase';
import { RunRebaseService } from '../api/run-commands/run-rebase.service';
import type { StepOptions } from '../core/errors/pipeline-result';

type Flow = Awaited<ReturnType<typeof createFlowHarness>>;

export const KEY = 'PROJ-480';
export const FEATURE = `feature/${KEY}-ship-the-field`;
export const NOTE = 'rebased onto the epic after main moved on';
const OWNER = 'ada';
export const MANIFEST = {
  '.swarmloop.json': JSON.stringify({ version: 1, image: 'node:22', setup: 'npm ci', cache: [], checks: ['npm test'] }),
};

export const task = (id: string): Subtask => ({
  id,
  title: `Task ${id}`,
  description: `Do ${id}.`,
  depends: [],
  files: [`src/${id}.ts`],
  proof: `${id}.spec.ts`,
  status: 'waiting',
});

export const requirements = `${JSON.stringify({
  prompt: 'Ship the field\n',
  tickets: [{ key: KEY, summary: 'Ship the field' }],
  plan: { name: 'plan', overview: '', items: ['do it'], decision: 'approve' },
})}\n`;

const OWN = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com'];

/**
 * Boots the flow of an epic in a repository with a real origin whose default branch is main, which reads green unless `greenMain` is off. Every command the app accepts
 * is pushed onto `sent`.
 */
export async function bootEpicFlow(
  sent: { type: string; key: string }[],
  docker: ReturnType<typeof checkDocker>,
  repoFiles?: Record<string, string>,
  blocks?: BlockAgentRunner,
  greenMain = true,
  /** Real steps besides the checks. */
  realSteps: StepName[] = [],
): Promise<Flow> {
  const flow = await createFlowHarness(KEY, {
    env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
    realHost: true,
    taskWorktrees: true,
    realSteps: ['checks', ...realSteps],
    repoFiles,
    blocks,
    sandboxCalls: docker.calls,
  });
  const commands = flow.app.app.get(CommandService);
  const accept = commands.accept.bind(commands);
  jest.spyOn(commands, 'accept').mockImplementation((type, key, payload, options) => {
    sent.push({ type, key });
    return accept(type, key, payload, options);
  });
  // The origin is an url, so the backlog layer reads a project from it; main is the default branch of the repository.
  await setOrigin(flow.app, 'demo', `file://${join(flow.app.root, 'demo.git')}`);
  flow.host.defaultBranchIs('main');
  if (greenMain) flow.host.defaultBranchPasses();
  return flow;
}

/** The helpers of the flows of an epic: its paths, its seed, a commit on main, a backlog pass and the parts' states. */
export function epicMainKit(flow: () => Flow) {
  const runs = () => flow().app.app.get(RunRepository);
  const documents = () => flow().app.app.get(DocumentRepository);
  const clone = () => join(flow().app.root, 'demo');
  const bare = () => join(flow().app.root, 'demo.git');
  const treeOf = (id: string) => join(flow().app.root, 'worktrees', `${KEY}-${id}`, 'demo');
  const childKey = (id: string) => `${KEY}-${id}`;
  /** The epic waits between passes, in a backlog of its own, with a run and a worktree for each subtask. */
  async function seedEpic(list: Subtask[], ownFile?: [string, string]): Promise<void> {
    const parent = await save(runs(), KEY, 'implement', 'waiting');
    parent.epicAt = '2026-01-01T00:00:00.000Z';
    parent.projects = 'demo\n';
    parent.codeHost = 'gitlab';
    await storeRun(runs(), parent);
    await documents().putDocument(parent, 'requirements', requirements);
    await documents().putDocument(parent, 'repos', 'demo\n');
    await documents().putDocument(parent, 'implementation', '- the epic\n');
    await documents().putDocument(parent, 'subtasks', `${JSON.stringify(list)}\n`);
    if (ownFile) {
      mkdirSync(join(flow().tree, 'src'), { recursive: true });
      writeFileSync(join(flow().tree, ownFile[0]), ownFile[1]);
      git(flow().tree, ['add', ownFile[0]]);
      git(flow().tree, [...OWN, 'commit', '-m', 'feat: the epic']);
      git(flow().tree, ['push', 'origin', FEATURE]);
    }
    git(clone(), ['fetch', 'origin']);
    for (const item of list) {
      const run = await save(runs(), childKey(item.id), 'implement', 'waiting');
      run.parentRunId = parent.id;
      run.taskId = item.id;
      run.codeHost = 'gitlab';
      run.prompt = `branch: ${FEATURE}\n`;
      await storeRun(runs(), run);
      for (const [kind, body] of [
        ['requirements', requirements],
        ['repos', 'demo\n'],
        ['implementation', '- shipped the task\n'],
      ]) {
        await documents().putDocument(run, kind, body);
      }
      partWorktree(item.id);
    }
    writeRunState(parent, {
      status: 'waiting',
      currentStep: 'implement',
      reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'subtasks run' },
    });
    await storeRun(runs(), parent);
    await seedBacklog();
  }

  function commitIn(tree: string, file: string, text: string): void {
    mkdirSync(join(tree, 'src'), { recursive: true });
    writeFileSync(join(tree, file), text);
    git(tree, ['add', file]);
    git(tree, [...OWN, 'commit', '-m', `feat: ${file}`]);
  }

  /** The worktree of a part on the epic's branch, with one commit of its own; the branch of the part. */
  function partWorktree(id: string): string {
    const key = childKey(id);
    mkdirSync(join(treeOf(id), '..'), { recursive: true });
    const branch = branchName(key, summaryForBranch(requirements, key));
    git(clone(), ['worktree', 'add', '-b', branch, treeOf(id), `origin/${FEATURE}`]);
    commitIn(treeOf(id), `src/${id}.ts`, `export const ${id} = 1;\n`);
    return branch;
  }

  /** A backlog whose one task is the epic, as a start of the backlog left it. */
  async function seedBacklog(): Promise<void> {
    flow().backlog();
    const backlogs = flow().app.app.get(BacklogRepository);
    const at = new Date(flow().app.clock.now()).toISOString();
    const backlog = await backlogs.saveBacklog({
      name: 'shop',
      owner: OWNER,
      repositories: ['demo'],
      mergeMode: 'green',
      paused: false,
      createdAt: at,
    });
    const milestone = await backlogs.saveMilestone({
      backlogId: backlog.id as number,
      number: 1,
      title: 'M1',
      goal: '',
      status: 'active',
      createdAt: at,
    });
    await backlogs.saveTask({
      backlogId: backlog.id as number,
      milestoneId: milestone.id as number,
      slug: 'epic',
      title: 'The epic',
      description: 'Ship the field',
      repositories: ['demo'],
      covers: [],
      depends: [],
      files: [],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: null,
      tunesChecks: null,
      status: 'waiting',
      runKey: KEY,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: {},
      madeBy: 'person',
      position: 1,
      createdAt: at,
    });
  }

  /** The fix of main that landed at `sha`: a merged task of the backlog with `fixesMain`. */
  async function mergeFix(sha: string): Promise<void> {
    const backlogs = flow().app.app.get(BacklogRepository);
    const [backlog] = await backlogs.listBacklogs();
    const epic = (await runs().findRun(KEY))!;
    const fix = await backlogs.saveTask({
      backlogId: backlog.id as number,
      milestoneId: null,
      slug: 'main-fix',
      title: 'Fix main',
      description: 'Fix main',
      repositories: ['demo'],
      covers: [],
      depends: [],
      files: [],
      proof: [],
      attachments: [],
      manual: false,
      fixesMain: 'demo',
      tunesChecks: null,
      status: 'merged',
      runKey: null,
      note: '',
      runNow: false,
      mergeOk: false,
      merged: { demo: sha },
      madeBy: 'person',
      position: 2,
      createdAt: epic.createdAt,
    });
    await runs().change(fix.key, (row) => {
      row.doneAt = new Date(Date.parse(epic.createdAt) - 5000).toISOString();
    });
  }

  /** A commit on main, pushed to origin from a clone of its own; the sha. */
  function landOnMain(file: string, text: string): string {
    const other = mkdtempSync(join(tmpdir(), 'swarmloop-main-'));
    try {
      git(other, ['clone', '--branch', 'main', bare(), 'main-clone']);
      const work = join(other, 'main-clone');
      commitIn(work, file, text);
      git(work, ['push', 'origin', 'main']);
      return git(work, ['rev-parse', 'HEAD']);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  }

  /** One pass of the backlog, and every command it started has ended. */
  async function backlogPass(): Promise<void> {
    await flow().backlog().scheduler.tick();
    await flow().app.settled();
  }

  /** Every command the epic's route started has ended, the moves of its tasks among them. */
  async function settleAll(): Promise<void> {
    await flow().app.settled();
  }

  async function block(id: string, code: string, step: string): Promise<void> {
    const run = (await runs().findRun(childKey(id)))!;
    writeRunState(run, { status: waitOrFail(code).status, currentStep: step, reason: { code, message: 'blocked' } });
    await storeRun(runs(), run);
  }

  const isIn = (tree: string, sha: string): boolean => {
    try {
      git(tree, ['merge-base', '--is-ancestor', sha, 'HEAD']);
      return true;
    } catch {
      return false;
    }
  };
  const notes = async (id: string) => handoffText(await documents().latestBody(childKey(id), 'handoff'));
  const stateOf = async (key: string) => storedState((await runs().findRun(key))!);

  /** A part waits in research on the question of its document, as a part that asked leaves it. */
  async function ask(id: string): Promise<void> {
    const run = (await runs().findRun(childKey(id)))!;
    await documents().putDocument(run, 'questions', '- Which type are the ids?\n');
    writeRunState(run, { status: 'waiting', currentStep: 'research', facts: { needsAnswers: true } });
    await storeRun(runs(), run);
  }

  /** The epic's pass hands its part's question up to whoever started the run, and the epic waits on its planner. */
  async function handUpQuestion(): Promise<void> {
    const root = flow().app.root;
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(agentStateDir(root, KEY, 'plan'), { recursive: true });
    const runtime = agentFor(flow().app.app.get(AppConfig).env, await runs().findRun(KEY), 'plan').runtime;
    await seedSession(flow().app.app.get(AgentStepRepository), KEY, 'plan', { chatId: 'chat-1', runtime });
    await documents().putDocument((await runs().findRun(KEY))!, 'contract', '- api (owner a): the api\n');
    await flow().app.pipeline.step('implement', KEY);
    await flow().app.settled();
  }

  const waitingKept = async (id: string) => {
    const state = await stateOf(childKey(id));
    const run = (await runs().findRun(childKey(id)))!;
    return { state: state.state, step: run.currentStep, started: flow().launched.includes(childKey(id)) };
  };

  return {
    runs,
    documents,
    bare,
    treeOf,
    childKey,
    seedEpic,
    seedBacklog,
    partWorktree,
    landOnMain,
    mergeFix,
    backlogPass,
    settleAll,
    block,
    isIn,
    notes,
    stateOf,
    ask,
    handUpQuestion,
    waitingKept,
  };
}

/** What a visit of a part saw of its worktree: the head it started on and the head it ended on. */
export interface PartVisit {
  start: string;
  end: string;
}

/** The part's start reaches the real driver, as a person's start does; the harness only records it otherwise. */
export function driveParts(flow: Flow): void {
  const started = PipelineService.prototype.startDetached.bind(flow.app.pipeline);
  jest
    .spyOn(flow.app.pipeline, 'startDetached')
    .mockImplementation((key: string, options?: StepOptions) => started(key, options));
}

/**
 * The first start of `partKey` is refused and put to its planner, whose answer waits for `answer.open()`. The drive of
 * the part holds the run meanwhile and goes on with no command once the answer comes. `waiting` opens when the driver
 * waits for the moves of the part after that: the visit has not started then, and none starts until the moves end.
 */
export function askOnce(flow: Flow, partKey: string) {
  const answer = gate();
  const waiting = gate();
  const door = flow.app.app.get(StartGate);
  const admit = door.admit.bind(door);
  let asked = false;
  jest.spyOn(door, 'admit').mockImplementation(async (key, step, options) => {
    if (key !== partKey || asked) return admit(key, step, options);
    asked = true;
    return {
      kind: 'refused',
      message: 'waiting for its planner',
      startLevel: 0,
      question: { from: partKey, text: 'Which type are the ids?' },
    };
  });
  jest.spyOn(flow.app.app.get(SubtaskPort), 'askUp').mockImplementation(async () => {
    await answer.passed;
    return { asked: 'epic-planner', level: 0, answer: 'Ids are numbers.' };
  });
  let answered = false;
  const moves = flow.app.app.get(RunMoves);
  const whenNoMove = moves.whenNoMove.bind(moves);
  jest.spyOn(moves, 'whenNoMove').mockImplementation((key) => {
    if (key === partKey && answered) waiting.open();
    return whenNoMove(key);
  });
  return {
    answer: () => {
      answered = true;
      answer.open();
    },
    waiting: waiting.passed,
  };
}

/**
 * The move of `partKey` stays open until `release()`: `before` holds the command of the move before it looks at the run,
 * `during` holds it inside the move, before the real rebase runs. `reached` opens when the move waits there.
 */
export function holdMove(flow: Flow, partKey: string, at: 'before' | 'during') {
  const reached = gate();
  const released = gate();
  const hold = async (key: string) => {
    if (key !== partKey) return;
    reached.open();
    await released.passed;
  };
  if (at === 'before') {
    const service = flow.app.app.get(RunRebaseService);
    const rebase = service.rebase.bind(service);
    jest.spyOn(service, 'rebase').mockImplementation(async (key, ...rest) => {
      await hold(key);
      return rebase(key, ...rest);
    });
  } else {
    const action = flow.app.app.get(RunRebase);
    const rebase = action.rebase.bind(action);
    jest.spyOn(action, 'rebase').mockImplementation(async (key, ...rest) => {
      await hold(key);
      return rebase(key, ...rest);
    });
  }
  return { reached: reached.passed, release: released.open };
}

/** An agent that commits in the worktree `tree()` names as it works on an implement visit of the run `key`. */
export class CommittingAgent extends BlockAgentRunner {
  committed = 0;

  constructor(
    private readonly key: string,
    private readonly tree: () => string,
  ) {
    super();
  }

  override async run(input: Parameters<BlockAgentRunner['run']>[0]) {
    if (input.step === 'implement' && input.runKey === this.key) {
      this.committed += 1;
      commitFile(this.tree(), `src/own-${this.committed}.ts`, `export const own = ${this.committed};\n`);
    }
    return super.run(input);
  }
}

/** A commit in a worktree, as an agent that ran `git commit` leaves it. */
function commitFile(tree: string, file: string, text: string): void {
  writeFileSync(join(tree, file), text);
  git(tree, ['add', file]);
  git(tree, [...OWN, 'commit', '-m', `feat: ${file}`]);
}
