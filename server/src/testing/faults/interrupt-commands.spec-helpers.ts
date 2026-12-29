import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { RunStop } from '../../agent/run/stop';
import { delay } from '../../core/runtime/delay';
import type { PipelineResult } from '../../core/errors/pipeline-result';
import { subtaskKey } from '../../core/errors/pipeline-result';
import { CommandService } from '../../pipeline/commands/command.service';
import { RunDriver } from '../../pipeline/lifecycle/driving/run-driver';
import type { CommandEntity } from '../../history/entities';
import { CommandRepository } from '../../history/commands/command.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { storedState, writeRunState } from '../../history/run-state';
import { SUBTASKS_KIND, type Subtask } from '../../contract/steps/subtask';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import type { CommandType } from '../../contract/commands/command';
import { save } from '../runs.spec-helpers';
import { storeRun } from '../store-run.spec-helpers';
import { createTestApp, type TestApp } from '../test-app';

/** How long a Stop waits for its drive to leave before it stores the run stopped by itself. */
export const STOP_WAIT_MS = 20_000;

/** How long a drive that is halted goes on: the step of a real run leaves this long after its containers stop. */
export const LEAVE_MS = 60_000;
/** The fake-time step `advance` moves by: small, so a wait armed in one step fires in the next. */
const STEP_MS = 1_000;
/** Jest's fake timers, with the two the database and the event loop need left real. */
export const FAKE: Parameters<typeof jest.useFakeTimers>[0] = { doNotFake: ['setImmediate', 'nextTick'] };

interface DriveCall {
  readonly key: string;
  readonly step: string;
  /** The app the call went to: a restart starts a new one. */
  readonly app: number;
}

type Ended = { ok: true; value: unknown } | { ok: false; error: unknown };

/** A command sent to the app: its id, and how it ends (its handler's value, or the error it ended with). */
interface Sent {
  readonly commandId: string;
  readonly ended: Promise<Ended>;
}

/** One app and everything the scenario knows of it: its drives, its Docker, and the Stops and parts sent. */
export class Scene {
  app!: TestApp;
  readonly drives: DriveCall[] = [];
  readonly docker = { silent: false };
  /** How many times a run's containers were asked to stop: a Stop's 20 s wait is armed right after its ask. */
  stopCalls = 0;
  /** The runs a Stop was sent to: a part whose epic got a Stop may read stopped too. */
  readonly asked = new Set<string>();
  readonly parents = new Map<string, string>();
  readonly keys: string[] = [];
  /** The keys whose first drive has been seen: a drive of a key again, after a restart included, leaves at once. */
  private readonly seen = new Set<string>();
  /** Called for the first drive of each key: it resolves when that drive may leave. */
  firstDrive: (key: string) => Promise<void> = (key) => leaveAfterHalt(this.app.app.get(RunStop).signal(key));
  generation = 0;

  get root(): string {
    return this.app.root;
  }

  /** The drive the runner calls for a key: it records the call, then leaves when the spec says so. */
  drive(step: string, key: string): Promise<PipelineResult> {
    this.drives.push({ key, step, app: this.generation });
    const first = !this.seen.has(key);
    this.seen.add(key);
    const left = first ? this.firstDrive(key) : Promise.resolve();
    return left.then(() => ({ exitCode: 0, message: `${key} left` }));
  }

  drivesOf(step: string): DriveCall[] {
    return this.drives.filter((call) => call.step === step);
  }
}

/** Resolves once `signal` aborts and the drive has then stood for `LEAVE_MS` of fake time. */
export async function leaveAfterHalt(signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
  await delay(LEAVE_MS);
}

/** Boots the real application with its handlers. Docker answers 'gone', or 'unknown' while `scene.docker.silent` is set. */
export async function bootScene(): Promise<Scene> {
  const scene = new Scene();
  scene.app = await createTestApp({
    sandbox: {
      stopRun: async () => {
        scene.stopCalls += 1;
        return scene.docker.silent ? 'unknown' : 'gone';
      },
    },
  });
  jest.spyOn(RunDriver.prototype, 'drive').mockImplementation((step, key) => scene.drive(step, key));
  return scene;
}

/** Stores a run at `step` with a prompt and its worktree folder. `save` stores the row; the drive is claimed by `claimDrive`. */
export async function seedRun(scene: Scene, key: string, step: string): Promise<void> {
  const runs = scene.app.app.get(RunRepository);
  await save(runs, key, step, 'waiting');
  await runs.change(key, (row) => {
    row.prompt = 'Ship the field';
  });
  mkdirSync(join(scene.root, 'worktrees', key), { recursive: true });
  scene.keys.push(key);
}

/**
 * Claims the run's drive the way a start does: the run is held by its drive until the drive leaves. The claim's step is
 * requirements, whose start needs no plan, so the step of the row and the steps the scenario replays stay apart.
 */
export async function claimDrive(scene: Scene, key: string): Promise<void> {
  const outcome = await scene.app.pipeline.startDetached(key, {}, 'requirements');
  if (outcome.kind !== 'started') throw new Error(`the drive of ${key} did not start: ${JSON.stringify(outcome)}`);
}

/** Stores the row as running and owned by this process: the state a working step leaves. */
export async function markRunning(scene: Scene, key: string): Promise<void> {
  await scene.app.app.get(RunRepository).change(key, (row) => {
    writeRunState(row, { status: 'running', ownerPid: process.pid });
  });
}

/** An epic at implement with a part per task, each part stored at the step given with it, and its worktree folders. */
export async function seedEpic(scene: Scene, key: string, parts: [Subtask, string][]): Promise<void> {
  const runs = scene.app.app.get(RunRepository);
  const parent = await save(runs, key, 'implement', 'waiting');
  parent.prompt = 'Ship the field';
  parent.epicAt = '2026-01-01T00:00:00.000Z';
  writeRunState(parent, {
    status: 'waiting',
    currentStep: 'implement',
    reason: { code: ERROR_CODES.SUBTASKS_RUNNING, message: 'waits for its subtasks' },
  });
  await storeRun(runs, parent);
  await scene.app.app
    .get(DocumentRepository)
    .putDocument(parent, SUBTASKS_KIND, JSON.stringify(parts.map(([part]) => part)));
  mkdirSync(join(scene.root, 'worktrees', key), { recursive: true });
  scene.keys.push(key);
  for (const [part, step] of parts) {
    const partKey = subtaskKey(key, part.id);
    const child = await save(runs, partKey, step, 'waiting');
    child.parentRunId = parent.id;
    child.taskId = part.id;
    child.prompt = 'Ship the field';
    await storeRun(runs, child);
    mkdirSync(join(scene.root, 'worktrees', partKey), { recursive: true });
    scene.keys.push(partKey);
    scene.parents.set(partKey, key);
  }
}

export function task(id: string, status: Subtask['status']): Subtask {
  return {
    id,
    title: `Task ${id}`,
    description: `Do ${id}.`,
    depends: [],
    files: [],
    proof: '',
    status,
  };
}

/** Submits a command and reads its end through the command service, never through HTTP. A Stop names its sender by `actor`. */
export async function send(
  scene: Scene,
  type: CommandType,
  key: string,
  payload: Record<string, unknown> = {},
  actor?: string,
): Promise<Sent> {
  if (type === 'stop') scene.asked.add(key);
  const commands = scene.app.app.get(CommandService);
  const { command } = await commands.accept(type, key, payload, actor ? { actor } : {});
  const ended = commands.outcome(command).then(
    (value): Ended => ({ ok: true, value }),
    (error: unknown): Ended => ({ ok: false, error }),
  );
  return { commandId: command.id, ended };
}

/**
 * Sends a Stop and returns once its own 20 s wait is armed: the Stop asks the containers to stop, and the wait starts right
 * after that answer, with no database work in between. Fake time moved after this call is the Stop's own wait.
 */
export async function sendStop(scene: Scene, key: string, by: string): Promise<Sent> {
  const asked = scene.stopCalls;
  const stop = await send(scene, 'stop', key, {}, by);
  await until(() => scene.stopCalls > asked);
  return stop;
}

/** The stored command with this id, read from the app's own repository. */
export function commandOf(scene: Scene, id: string): Promise<CommandEntity | null> {
  return scene.app.app.get(CommandRepository).find(id);
}

/** What a scenario compares before and after a wait: the step, the generation, the state and the prompt of a run. */
export async function snapshot(scene: Scene, key: string) {
  const run = await scene.app.app.get(RunRepository).findRun(key);
  return {
    exists: run !== null,
    step: run?.currentStep ?? null,
    generation: run?.generation ?? null,
    state: run ? storedState(run).state : null,
    outcome: run ? storedState(run).outcome : null,
    prompt: run?.prompt ?? null,
  };
}

/** Whether a run row and its worktree folder are both still there. */
export async function present(scene: Scene, key: string): Promise<boolean> {
  const row = (await scene.app.app.get(RunRepository).findRun(key)) !== null;
  return row && existsSync(join(scene.root, 'worktrees', key));
}

/** Moves fake time in steps, so each wait that starts on the way is armed when its time comes. */
export async function advance(ms: number): Promise<void> {
  for (let waited = 0; waited < ms; waited += STEP_MS) {
    await jest.advanceTimersByTimeAsync(STEP_MS);
  }
}

/** Waits for database work: the condition is checked after each turn of the event loop, until it holds. */
export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) await yieldIo();
}

function yieldIo(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The app stops and a new one starts on the same state, as a server restart does. Fake timers are off while it boots. */
export async function restartScene(scene: Scene): Promise<void> {
  jest.useRealTimers();
  scene.app = await scene.app.restart();
  scene.generation += 1;
  jest.useFakeTimers(FAKE);
}

/** Fails when a run reads stopped and no Stop was sent for it, or for the epic it is a part of. */
export async function expectNoUnasked(scene: Scene): Promise<void> {
  const runs = scene.app.app.get(RunRepository);
  for (const key of scene.keys) {
    const run = await runs.findRun(key);
    if (!run || storedState(run).state !== 'stopped') continue;
    const asked = scene.asked.has(key) || scene.asked.has(scene.parents.get(key) ?? '');
    if (!asked) throw new Error(`${key} reads stopped, and no Stop was sent for it`);
  }
}
