import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import type { PlanResult } from '../agent-result/definitions/plan/plan';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { BacklogChatRepository } from '../history/backlog/chat.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import type { RunEntity } from '../history/entities';
import type { FlowItem } from '../contract/api';
import { AttachmentStore } from '../history/files/attachment-store';
import { RunRepository } from '../history/runs/run.repository';
import { storedState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import type { StepName } from '../contract/steps/steps';
import { ARTIFACTS } from '../steps/contract/artifacts';
import { RunNames } from '../steps/shared/reports/run-names';
import type {
  CapturePagesInput,
  CaptureResult,
  RenderDrawingInput,
  ScreenCapture,
} from '../steps/shared/screens/screen-capture';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeScreenCapture } from './fakes/fake-screen-capture';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { checkDocker } from './check-docker.spec-helpers';
import { createFlowHarness, setOrigin } from './flow-harness';
import { gitWorktree } from './git-worktree.spec-helpers';
import { BlockAgentRunner, PLAN_CHANGE, type ScriptedAnswer } from './result-answer';
import { git, remember } from './runs.spec-helpers';

export const OWNER = 'owner';
export const BACKLOG = 'shop';

/** The renderer of a flow whose root is made by the harness: it takes the fake once the root is known. */
class LateCapture implements ScreenCapture {
  inner: FakeScreenCapture | null = null;

  capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    return (this.inner as FakeScreenCapture).capturePages(input);
  }

  renderDrawing(input: RenderDrawingInput): Promise<CaptureResult> {
    return (this.inner as FakeScreenCapture).renderDrawing(input);
  }
}

/** The manifest of a project with two named screens, `home` and `settings`, and the given approval of pictures. */
function screensManifest(approval: 'person' | 'planner' | 'agent'): string {
  return JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [
        { name: 'home', path: '/', sizes: [{ width: 20, height: 10 }] },
        { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
      ],
    },
    design: { approval },
  });
}

/** A picture a plan draws: of the page `home` unless it names another, and of a state when it names one. */
type Drawing = { page?: string; state?: string; html: string };

/** A plan result for the task of a screen; with drawings it draws each of them. */
export function planOf(...drawings: Drawing[]): ScriptedAnswer {
  return {
    block: {
      summary: ['planned the screen'],
      change: PLAN_CHANGE,
      plan: ['build the home page - files: web/home/page.tsx - proof: home.spec.ts'],
      covers: [['R1']],
      ...(drawings.length > 0 ? { drawings: drawings.map((drawing) => ({ page: 'home', ...drawing })) } : {}),
    },
  };
}

/** A plan result that asks for the OK of the pictures again, with its explanation for the person. */
export function asksAgain(explanation: string): ScriptedAnswer {
  return { block: { summary: ['asked the pictures again'], change: PLAN_CHANGE, askPictures: explanation } };
}

/** One turn of the backlog planner; a spec pushes its actions once the key of the run is known. */
export function turnOf(say: string): { block: { say: string; actions: unknown[] } } {
  return { block: { say, actions: [] } };
}

/** What a spec drives: the booted flow, the agent's scripts and the steps of the backlog and its runs. */
interface PictureWorld {
  flow: Awaited<ReturnType<typeof createFlowHarness>>;
  blocks: BlockAgentRunner;
  get<T>(token: new (...args: never[]) => T): T;
  begin(count: number): Promise<void>;
  runs(): Promise<Record<string, string>>;
  start(ids: string[]): Promise<Record<string, string>>;
  plan(runKey: string, checkPages?: string[]): Promise<void>;
  /** The run takes the real commit step, on the real git worktree of a flow booted with `git`. */
  commit(runKey: string): Promise<void>;
  /** The run takes the named real step, and the passes after it settle. */
  step(name: StepName, runKey: string): Promise<void>;
  /** The paths the last commit of the run's worktree holds. */
  committedPaths(runKey: string): string[];
  again(runKey: string): Promise<void>;
  plannerPass(): Promise<void>;
  /** The person's message in the backlog chat, stored as the chat route stores it; the planner takes it at its next pass. Its id is what a relay of the words names. */
  say(words: string): Promise<number>;
  state(runKey: string): Promise<ReturnType<typeof storedState>>;
  run(runKey: string): Promise<RunEntity>;
  items(runKey: string): Promise<FlowItem[]>;
  tree(runKey: string): string;
  /** The files the run holds in its attachments, sorted by name. */
  attached(runKey: string): string[];
  /** The plan result the run stored last, read as the plan step reads it. */
  storedPlan(runKey: string): Promise<PlanResult>;
  /** The renders the renderer made of the drawings of every run of the flow, in order. */
  renders(): RenderDrawingInput[];
}

/**
 * A backlog of tasks `a` and `b`, each of a screen `home` file, run through the real plan step with a fake renderer.
 * With `git`, the worktree of a run is a real git repository and the commit step is the real one.
 */
export async function bootPictureFlow(
  key: string,
  approval: 'person' | 'planner' | 'agent',
  scripts: { plan: ScriptedAnswer[]; planner: ScriptedAnswer[] },
  options: { git?: boolean; review?: boolean } = {},
): Promise<PictureWorld> {
  const blocks = new BlockAgentRunner({ plan: scripts.plan, 'backlog-plan': scripts.planner });
  const capture = new LateCapture();
  const review = options.review === true;
  const flow = await createFlowHarness(key, {
    env: { CHECKOUTS_ROOT: '.', RUNS_PARALLEL: '4', ...FAKE_MODEL_KEY },
    realImplement: review ? 'all' : false,
    realReview: review,
    realSteps: [...(options.git ? ['commit' as const] : []), ...(review ? ['checks' as const] : [])],
    ...(review ? { sandboxCalls: checkDocker(() => 0).calls } : {}),
    blocks,
    screenCapture: capture,
  });
  capture.inner = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: flow.app.root })));
  const url = `file://${join(flow.app.root, 'demo.git')}`;
  await setOrigin(flow.app, 'demo', url);
  remoteProject(url);
  flow.host.defaultBranchPasses();
  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);

  /** The worktree of a run: a git repository on the run's branch, with the project's manifest committed, as the steps read it. */
  async function baseCommit(run: RunEntity, tree: string): Promise<void> {
    gitWorktree(tree);
    git(tree, ['remote', 'add', 'origin', url]);
    git(tree, ['config', 'user.email', 'dev@example.com']);
    git(tree, ['config', 'user.name', 'Dev']);
    writeFileSync(join(tree, '.swarmloop.json'), screensManifest(approval));
    git(tree, ['add', '.swarmloop.json']);
    git(tree, ['commit', '-q', '-m', 'base']);
    await onBranch(run, tree);
  }

  async function onBranch(run: RunEntity, tree: string): Promise<void> {
    const branch = (await get(RunNames).branchOf(run, ['demo']))('demo');
    git(tree, ['switch', '-q', '-c', branch]);
  }

  const world: PictureWorld = {
    flow,
    blocks,
    get,
    /** A backlog with one milestone of `count` requirements, running. */
    async begin(count: number): Promise<void> {
      const { actions } = flow.backlog();
      await actions.createBacklog(OWNER, { name: BACKLOG, repositories: ['demo'], mergeMode: 'green' });
      await actions.proposeMilestone(OWNER, BACKLOG, { title: 'Ship the shop', goal: 'Customers can order.' });
      const texts = Array.from({ length: count }, (_, index) => `Requirement ${index + 1} is met`);
      await actions.addRequirements(OWNER, BACKLOG, 1, { texts });
      await actions.runMilestone(OWNER, BACKLOG, 1);
    },
    /** The runs of the tasks the backlog has started, by task. */
    async runs(): Promise<Record<string, string>> {
      await flow.backlog().scheduler.tick();
      const backlog = (await get(BacklogRepository).findBacklog(BACKLOG))!;
      const tasks = await get(BacklogRepository).tasks(backlog.id as number);
      return Object.fromEntries(tasks.flatMap((task) => (task.runKey ? [[task.slug, task.runKey]] : [])));
    },
    /** The backlog with a task for each id, each naming the screen's source file; the first milestone runs. */
    async start(ids: string[]): Promise<Record<string, string>> {
      await world.begin(ids.length);
      const { actions } = flow.backlog();
      await actions.addTasks(
        OWNER,
        BACKLOG,
        ids.map((id, index) => ({
          id,
          title: `Task ${id}`,
          description: `Do ${id}.`,
          repositories: ['demo'],
          files: [`web/${id}/page.tsx`],
          proof: [`${id}.spec.ts`],
          milestone: 1,
          covers: [`M1.R${index + 1}`],
          depends: [],
        })),
      );
      return world.runs();
    },
    /** The run takes the plan step in the worktree of the project, for a brief that asked to check `checkPages` (the page `home` by default), and the passes after it settle. */
    async plan(runKey: string, checkPages = ['home']): Promise<void> {
      const run = await remember(get(RunRepository), get(DocumentRepository), runKey, 'plan', 'waiting');
      const tree = join(flow.app.root, 'worktrees', runKey, 'demo');
      mkdirSync(tree, { recursive: true });
      if (!existsSync(join(tree, '.git'))) await baseCommit(run, tree);
      await get(DocumentRepository).putDocument(run, 'requirement_list', '[{"id":"R1","text":"ship the page"}]\n');
      await get(DocumentRepository).putDocument(run, 'check_pages', JSON.stringify(checkPages));
      await get(DocumentRepository).putDocument(
        run,
        ARTIFACTS.researchResult.kind,
        ARTIFACTS.researchResult.format({ summary: [], questions: [], impact: [], checkPages }),
      );
      await world.again(runKey);
    },
    async step(name: StepName, runKey: string): Promise<void> {
      await flow.app.pipeline.step(name, runKey);
      await flow.app.settled();
    },
    commit: (runKey: string) => world.step('commit', runKey),
    committedPaths: (runKey: string) =>
      git(world.tree(runKey), ['show', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean),
    /** The next visit of the plan step of a run that waited, and the passes after it. */
    async again(runKey: string): Promise<void> {
      await flow.app.pipeline.step('plan', runKey);
      await flow.app.settled();
      await flow.tick();
    },
    async say(words: string): Promise<number> {
      const backlog = (await get(BacklogRepository).findBacklog(BACKLOG))!;
      const stored = await get(BacklogChatRepository).addPersonMessage(
        backlog.id as number,
        words,
        `message-${words}`,
        [],
      );
      return stored!.id as number;
    },
    /** One scheduler pass and the planner turn it wakes. */
    async plannerPass(): Promise<void> {
      await flow.backlog().scheduler.tick();
      await flow.app.settled();
    },
    state: async (runKey: string) => storedState((await get(RunRepository).findRun(runKey))!),
    run: async (runKey: string) => (await get(RunRepository).findRun(runKey))!,
    items: async (runKey: string) => (await get(RunQueriesService).flow(runKey)).items,
    tree: (runKey: string) => join(flow.app.root, 'worktrees', runKey, 'demo'),
    attached: (runKey: string) => get(AttachmentStore).names(runKey),
    async storedPlan(runKey: string): Promise<PlanResult> {
      const body = await get(DocumentRepository).latestBody(runKey, ARTIFACTS.planResult.kind);
      return ARTIFACTS.planResult.parse(body!);
    },
    renders: () => capture.inner?.drawingCalls ?? [],
  };
  return world;
}
