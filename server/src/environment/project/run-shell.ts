import { createHash } from 'crypto';
import { createWriteStream, mkdirSync, writeFileSync } from 'fs';
import { basename, dirname } from 'path';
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
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { CpuSlice } from '../../sandbox/launch/types';
import { startShell, type ShellInput } from './shell-launch';
import { ShellLive } from './shell-live';

const SETUP_TIMEOUT_MS = 30 * 60_000;
const TAIL_LINES = 80;
const TAIL_CHARS = 6000;

export interface ShellDeps {
  root: string;
  clock: Clock;
  sandbox: Pick<SandboxService, 'spawn' | 'kill' | 'stats'>;
  /** The kept need of a setup, for its place in the gate's line. Without it a setup counts by its samples. */
  needs?: Pick<KeptNeedsRepository, 'need'>;
  live?: Pick<LiveHub, 'log'>;
  /** True for a run the user stopped: its containers die by docker stop and kill, not by their memory cap. */
  halted?: (key: string) => boolean;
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
  let timedOut = false;
  const key = shellWorkKey(mount, command, phase, check?.name ?? input.checkName);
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
  );
  const take = containerSampler(
    sandbox,
    clock,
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
  const sampler = markedInterval('check sample', take, SAMPLE_MS);
  let partial = '';
  const read = (chunk: Buffer) => {
    const text = partial + chunk.toString('utf8');
    const parts = text.split(/\r?\n/);
    partial = parts.pop() ?? '';
    add(...parts);
    view.show();
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  const exitCode = await new Promise<number>((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      add(`${phase} timed out after ${SETUP_TIMEOUT_MS / 60_000} min`);
      void sandbox.kill(child.containerName).then(
        () => resolve(124),
        () => resolve(124),
      );
    }, SETUP_TIMEOUT_MS);
    child.once('error', (error: Error) => {
      clearTimeout(timer);
      add(`docker could not start: ${error.message}`);
      resolve(1);
    });
    child.once('close', (code: number | null) => {
      clearTimeout(timer);
      resolve(timedOut ? 124 : (code ?? 1));
    });
  });
  clearInterval(sampler);
  if (partial) {
    add(partial);
  }
  add(`exit ${exitCode}`);
  view.show(true);
  finish({ exitCode, timedOut, output: lines.join('\n'), outputLines: total });
  await new Promise<void>((done) => file.end(done));
  if (!check) {
    mkdirSync(dirname(outputFile), { recursive: true });
    writeFileSync(outputFile, `${lines.join('\n')}\n`);
  }
  const tail = markedTail(lines, total, TAIL_LINES, TAIL_CHARS, logFile);
  return killedByMemoryCap({
    exitCode,
    memoryCapBytes: child.memoryCapBytes,
    killedBySwarmloop: timedOut,
    stopped: deps.halted?.(input.key) ?? false,
  })
    ? { exitCode, tail, outOfMemoryBytes: child.memoryCapBytes }
    : { exitCode, tail };
}
