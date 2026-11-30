import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AppConfig } from '../config/env/env';
import { RunQueriesService } from '../api/run-queries/run-queries.service';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { DocumentRepository } from '../history/documents/document.repository';
import type { RunEntity } from '../history/entities';
import type { FlowItem } from '../contract/api';
import { RunRepository } from '../history/runs/run.repository';
import { storedState } from '../history/run-state';
import { remoteProject } from '../integrations/code-host/remote-project';
import { BacklogPlanner } from '../pipeline/backlog/planner/backlog-planner';
import { CommandService } from '../pipeline/commands/command.service';
import type {
  CapturePagesInput,
  CaptureResult,
  RenderMockupInput,
  ScreenCapture,
} from '../steps/shared/screens/screen-capture';
import { testEnv } from '../config/env/env.spec-helpers';
import { FakeScreenCapture } from './fakes/fake-screen-capture';
import { FAKE_MODEL_KEY } from './env.spec-helpers';
import { createFlowHarness } from './flow-harness';
import { BlockAgentRunner, type ScriptedAnswer } from './result-answer';
import { git, remember } from './runs.spec-helpers';

export const OWNER = 'owner';
export const BACKLOG = 'shop';

/** The renderer of a flow whose root is made by the harness: it takes the fake once the root is known. */
class LateCapture implements ScreenCapture {
  inner: FakeScreenCapture | null = null;

  capturePages(input: CapturePagesInput): Promise<CaptureResult> {
    return (this.inner as FakeScreenCapture).capturePages(input);
  }

  renderMockup(input: RenderMockupInput): Promise<CaptureResult> {
    return (this.inner as FakeScreenCapture).renderMockup(input);
  }
}

/** The manifest of a project with one named screen, `home`, and the given approval of mockups. */
export function screensManifest(approval: 'person' | 'planner' | 'agent'): string {
  return JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [
        { name: 'home', path: '/', sizes: [{ width: 20, height: 10 }], paths: ['web/home'] },
        { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }], paths: ['web/settings'] },
      ],
    },
    design: { approval },
  });
}

/** A mockup a plan draws: of `home` unless it names a screen. */
interface Drawing {
  screen?: string;
  change: 'new' | 'redesign' | 'small';
  html: string;
}

/** A plan result for the task of a screen; with drawings it draws each of them. */
export function planOf(...drawings: Drawing[]): ScriptedAnswer {
  return {
    block: {
      summary: ['planned the screen'],
      plan: ['build the home page - files: web/home/page.tsx - proof: home.spec.ts'],
      covers: [['R1']],
      ...(drawings.length > 0 ? { mockups: drawings.map((drawing) => ({ screen: 'home', ...drawing })) } : {}),
    },
  };
}

/** One turn of the backlog planner; a spec pushes its actions once the key of the run is known. */
export function turnOf(say: string): { block: { say: string; actions: unknown[] } } {
  return { block: { say, actions: [] } };
}

/** What a spec drives: the booted flow, the agent's scripts and the steps of the backlog and its runs. */
interface MockupWorld {
  flow: Awaited<ReturnType<typeof createFlowHarness>>;
  blocks: BlockAgentRunner;
  renders: FakeScreenCapture;
  get<T>(token: new (...args: never[]) => T): T;
  begin(count: number): Promise<void>;
  runs(): Promise<Record<string, string>>;
  start(ids: string[]): Promise<Record<string, string>>;
  plan(runKey: string, committed?: Record<string, string>): Promise<void>;
  again(runKey: string): Promise<void>;
  plannerPass(): Promise<void>;
  state(runKey: string): Promise<ReturnType<typeof storedState>>;
  run(runKey: string): Promise<RunEntity>;
  items(runKey: string): Promise<FlowItem[]>;
  tree(runKey: string): string;
  close(): Promise<void>;
}

/** A backlog of tasks `a` and `b`, each of a screen `home` file, run through the real plan step with a fake renderer. */
export async function bootMockupFlow(
  key: string,
  approval: 'person' | 'planner' | 'agent',
  scripts: { plan: ScriptedAnswer[]; planner: ScriptedAnswer[] },
): Promise<MockupWorld> {
  const blocks = new BlockAgentRunner({ plan: scripts.plan, 'backlog-plan': scripts.planner });
  const capture = new LateCapture();
  const flow = await createFlowHarness(key, {
    env: { CHECKOUTS_ROOT: '.', ...FAKE_MODEL_KEY },
    realImplement: false,
    realReview: false,
    blocks,
    screenCapture: capture,
  });
  capture.inner = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: flow.app.root })));
  const url = `file://${join(flow.app.root, 'demo.git')}`;
  git(join(flow.app.root, 'demo'), ['remote', 'set-url', 'origin', url]);
  remoteProject(url);
  flow.host.defaultBranchPasses();
  const get = <T>(token: new (...args: never[]) => T): T => flow.app.app.get(token);

  const world: MockupWorld = {
    flow,
    blocks,
    renders: capture.inner,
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
    /** The run takes the plan step in the worktree of the project, and the passes after it settle. */
    async plan(runKey: string, committed?: Record<string, string>): Promise<void> {
      const run = await remember(get(RunRepository), get(DocumentRepository), runKey, 'plan', 'waiting');
      const tree = join(flow.app.root, 'worktrees', runKey, 'demo');
      mkdirSync(tree, { recursive: true });
      writeFileSync(join(tree, '.swarmloop.json'), screensManifest(approval));
      for (const [file, content] of Object.entries(committed ?? {})) {
        mkdirSync(join(tree, file, '..'), { recursive: true });
        writeFileSync(join(tree, file), content);
      }
      await get(DocumentRepository).putDocument(run, 'requirement_list', '[{"id":"R1","text":"ship the page"}]\n');
      await world.again(runKey);
    },
    /** The next visit of the plan step of a run that waited, and the passes after it. */
    async again(runKey: string): Promise<void> {
      await flow.app.pipeline.step('plan', runKey);
      await flow.app.pipeline.whenIdle(runKey);
      await flow.tick();
    },
    /** One scheduler pass and the planner turn it wakes. */
    async plannerPass(): Promise<void> {
      await flow.backlog().scheduler.tick();
      await get(BacklogPlanner).whenIdle();
    },
    state: async (runKey: string) => storedState((await get(RunRepository).findRun(runKey))!),
    run: async (runKey: string) => (await get(RunRepository).findRun(runKey))!,
    items: async (runKey: string) => (await get(RunQueriesService).flow(runKey)).items,
    tree: (runKey: string) => join(flow.app.root, 'worktrees', runKey, 'demo'),
    async close(): Promise<void> {
      jest.restoreAllMocks();
      await get(CommandService).idle();
      await flow.close();
    },
  };
  return world;
}
