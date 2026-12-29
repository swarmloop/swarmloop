import { createHash } from 'crypto';
import { createWriteStream, mkdirSync, writeFileSync, type WriteStream } from 'fs';
import { basename, dirname } from 'path';
import { haltReason } from '../../core/errors/halted-runs';
import { SAMPLE_MS } from '../../core/runtime/awake-time';
import type { Clock } from '../../core/clock';
import { markedInterval } from '../../core/output/entered-marks';
import { markedTail, runLogPath } from '../../core/output/run-logs';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import { startCommandSpan } from '../../core/output/step-event-scope';
import { LIVE_CHECK_LINES } from '../../contract/views/live-parts';
import type { LiveHub } from '../../live/live.hub';
import type { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import type { WorkKey } from '../../history/stats/kept-needs';
import { containerSampler } from '../../sandbox/containers/container-sampler';
import type { ManifestHosts, ProjectLaunch } from '../../sandbox/launch/launch';
import { killedByMemoryCap } from '../../sandbox/limits/memory-cap-kill';
import { prepareRunTmp, runTmpDir } from '../../sandbox/mounts/run-tmp';
import { agentStateDir, sandboxUserId } from '../../sandbox/launch/launch';
import type { SandboxChild, SandboxService } from '../../sandbox/sandbox.service';
import type { CpuSlice } from '../../sandbox/launch/types';
import { startShell, type ShellInput } from './shell-launch';
import { ShellLive } from './shell-live';

const SETUP_TIMEOUT_MS = 30 * 60_000;
const TAIL_LINES = 80;
const TAIL_CHARS = 6000;

export interface ShellDeps {
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'kill' | 'stats' | 'remove'>;
  /** The kept need of a setup, for its place in the gate's line. Without it a setup counts by its samples. */
  needs?: Pick<KeptNeedsRepository, 'need'>;
  live?: Pick<LiveHub, 'log'>;
  /** True for a run the user stopped: its containers die by docker stop and kill, not by their memory cap. */
  halted?: (key: string) => boolean;
  /** The halt signal of a run: a halt ends the shell's start and its wait, and removes its container. */
  signal?: (key: string) => AbortSignal;
}

/**
 * A shell a halt ended: its sampler stops, its span and log file close, its container is removed, and the halt's reason
 * is thrown. This runs before the exit code is read, so an aborted child never reads as a failed command.
 */
async function endHalted(
  sandbox: Pick<SandboxService, 'remove'>,
  containerName: string,
  signal: AbortSignal,
  sampler: NodeJS.Timeout,
  finish: (end: { exitCode: number | null }) => void,
  file: WriteStream,
): Promise<never> {
  clearInterval(sampler);
  finish({ exitCode: null });
  await new Promise<void>((done) => file.end(done));
  await sandbox.remove(containerName);
  throw haltReason(signal);
}

/** The kept need of a setup: its repository, kind setup and name 'setup'. */
export function setupWorkKey(repository: string): WorkKey {
  return { repository, kind: 'setup', name: 'setup' };
}

/** The key the samples of a setup or a check command are kept under: the phase tells which, and a check is named by its entry or by `name`. */
export function shellWorkKey(mount: SandboxMount, command: string, phase: 'setup' | 'checks', name?: string): WorkKey {
  const repository = basename(mount.hostPath);
  return phase === 'checks' ? { repository, kind: 'check', name: name ?? command } : setupWorkKey(repository);
}

/** A setup waits in the gate's line with its kept need, and its log says why; a check's own line asks the room. */
function setupHold(deps: ShellDeps, key: WorkKey, phase: 'setup' | 'checks', add: (text: string) => void) {
  return phase === 'checks' ? {} : { need: deps.needs?.need(key, false), onWait: (text: string) => add(text) };
}

/**
 * Splits the child's output into lines for `add`. The returned function stops reading the output and gives the last line
 * still missing its end, so nothing is added after the caller closes the log.
 */
function attachOutput(child: SandboxChild, add: (...added: string[]) => void, show: () => void): () => string {
  let partial = '';
  const read = (chunk: Buffer) => {
    const text = partial + chunk.toString('utf8');
    const parts = text.split(/\r?\n/);
    partial = parts.pop() ?? '';
    add(...parts);
    show();
  };
  const streams = [child.stdout, child.stderr];
  for (const stream of streams) {
    stream?.on('data', read);
  }
  return () => {
    for (const stream of streams) {
      stream?.off('data', read);
    }
    return partial;
  };
}

/** Samples the child's container until the shell ends; a check's samples also go to its live view. */
function sampleChild(
  deps: ShellDeps,
  input: ShellInput,
  child: SandboxChild,
  key: WorkKey,
  check: { index: number } | undefined,
  view: ShellLive,
): ReturnType<typeof markedInterval> {
  const take = containerSampler(
    deps.sandbox,
    deps.clock,
    child.containerName,
    check ? String(check.index) : 'setup',
    (sample) => {
      input.samples?.push(sample);
      input.peaks?.note(key, sample);
      if (check) {
        view.sampled(sample);
        view.show(true);
      }
    },
  );
  take();
  return markedInterval('check sample', take, SAMPLE_MS);
}

/** The result of a shell: its exit code and tail, and the memory cap it hit when the kernel killed it for memory. */
function shellResult(
  child: SandboxChild,
  exitCode: number,
  timedOut: boolean,
  stopped: boolean,
  tail: string,
): { exitCode: number; tail: string; outOfMemoryBytes?: number } {
  return killedByMemoryCap({ exitCode, memoryCapBytes: child.memoryCapBytes, killedBySwarmloop: timedOut, stopped })
    ? { exitCode, tail, outOfMemoryBytes: child.memoryCapBytes }
    : { exitCode, tail };
}

/**
 * Waits for a shell's exit. A command that runs out of its time is killed and answers 124; a child that does not start
 * answers 1. A halt ends the child with its reason, so the caller checks the signal before it uses the code.
 */
function awaitExit(
  sandbox: Pick<SandboxService, 'kill'>,
  child: SandboxChild,
  phase: 'setup' | 'checks',
  add: (...added: string[]) => void,
  signal: AbortSignal | undefined,
): Promise<{ exitCode: number; timedOut: boolean }> {
  let timedOut = false;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      add(`${phase} timed out after ${SETUP_TIMEOUT_MS / 60_000} min`);
      void sandbox.kill(child.containerName).then(
        () => resolve({ exitCode: 124, timedOut }),
        () => resolve({ exitCode: 124, timedOut }),
      );
    }, SETUP_TIMEOUT_MS);
    child.once('error', (error: Error) => {
      clearTimeout(timer);
      if (!signal?.aborted) add(`docker could not start: ${error.message}`);
      resolve({ exitCode: 1, timedOut });
    });
    child.once('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ exitCode: timedOut ? 124 : (code ?? 1), timedOut });
    });
  });
}

/**
 * The setup and each check command run in the project image with no model key. The output goes to the step log; every
 * command also streams its full output to its own file in the run's log folder, and the returned tail marks the lines
 * it leaves out. Its container is sampled like the agent's.
 */
export async function runShell(
  deps: ShellDeps,
  input: ShellInput,
  launch: ProjectLaunch,
  command: string,
  mount: SandboxMount,
  phase: 'setup' | 'checks',
  /** `unit` names the command's state and /tmp folders when another owner runs it; else the repository and index do. */
  check?: { index: number; file: string; name?: string; unit?: string },
  /** The manifest hosts of the setup. Checks get none. */
  manifest?: ManifestHosts,
  /** The number of the check place the command runs in. */
  place?: number,
  /** The allocation used at admission, including an explicit unknown-core fallback. */
  cpuSlice?: CpuSlice | null,
): Promise<{ exitCode: number; tail: string; outOfMemoryBytes?: number }> {
  const { root, clock, sandbox, live } = deps;
  const userId = sandboxUserId();
  const unit = check ? (check.unit ?? `${basename(mount.hostPath)}-${check.index}`) : basename(mount.hostPath);
  const statePath = agentStateDir(root, input.key, `${phase}-${unit}`);
  // Setup and checks never see what an earlier command left in /tmp, so a verdict does not depend on it.
  const tmp = await prepareRunTmp(runTmpDir(root, input.key, `${phase}-${unit}`), userId, true);
  // Every command streams to its file, so memory keeps only the window the live view and the tail read.
  const keep = check ? LIVE_CHECK_LINES : 2000;
  const lines: string[] = [`$ ${command}`];
  let total = 1;
  const digest = createHash('sha1').update(command).digest('hex').slice(0, 8);
  const logFile =
    check?.file ??
    runLogPath(root, input.key, `${input.step}-${input.run?.activeAttempt ?? ''}-${phase}-${unit}-${digest}`);
  if (check) {
    mkdirSync(dirname(check.file), { recursive: true });
  }
  const file = createWriteStream(logFile, { flags: 'w' });
  const view = new ShellLive(clock, live, { key: input.key, step: input.step, command: check?.index }, lines);
  const write = (text: string) => {
    file.write(text);
    view.written(text);
  };
  write(`${lines[0]}\n`);
  const add = (...added: string[]) => {
    lines.push(...added);
    total += added.length;
    write(added.map((line) => `${line}\n`).join(''));
    if (lines.length > keep) {
      lines.splice(1, lines.length - keep);
    }
  };
  view.show(true);
  const outputFile = runLogPath(root, input.key, `${phase}-output`);
  const finish = startCommandSpan({
    actor: 'server',
    repo: basename(mount.hostPath),
    cwd: mount.hostPath,
    executable: 'sh',
    args: [command],
  });
  const key = shellWorkKey(mount, command, phase, check?.name ?? input.checkName);
  const signal = deps.signal?.(input.key);
  const child = await startShell(
    sandbox,
    {
      input,
      launch,
      command,
      mount,
      phase,
      check,
      place,
      cpuSlice,
      manifest,
      statePath,
      userId,
      tmp,
      ...setupHold(deps, key, phase, add),
    },
    () => view.paused(),
    async () => {
      finish({ exitCode: null });
      await new Promise<void>((done) => file.end(done));
    },
    signal,
  );
  const sampler = sampleChild(deps, input, child, key, check, view);
  const stopOutput = attachOutput(child, add, () => view.show());
  const { exitCode, timedOut } = await awaitExit(sandbox, child, phase, add, signal);
  const partial = stopOutput();
  if (partial) {
    add(partial);
  }
  if (signal?.aborted) {
    return endHalted(sandbox, child.containerName, signal, sampler, finish, file);
  }
  clearInterval(sampler);
  add(`exit ${exitCode}`);
  view.show(true);
  finish({ exitCode, timedOut, output: lines.join('\n'), outputLines: total });
  await new Promise<void>((done) => file.end(done));
  if (!check) {
    mkdirSync(dirname(outputFile), { recursive: true });
    writeFileSync(outputFile, `${lines.join('\n')}\n`);
  }
  const tail = markedTail(lines, total, TAIL_LINES, TAIL_CHARS, logFile);
  return shellResult(child, exitCode, timedOut, deps.halted?.(input.key) ?? false, tail);
}
