import { basename, join } from 'path';
import { untilSignal } from '../../core/errors/halted-runs';
import { runLogPath } from '../../core/output/run-logs';
import { delay } from '../../core/runtime/delay';
import { haltSignal } from '../../core/runtime/halt-scope';
import { dockerFailure, type CheckNetwork } from '../../sandbox/containers/check-network';
import { agentStateDir, sandboxUserId } from '../../sandbox/launch/launch';
import { serviceContainer } from '../../sandbox/launch/service-names';
import { steadyServeEnv } from '../../sandbox/render/steady-page';
import { prepareRunTmp, runTmpDir } from '../../sandbox/mounts/run-tmp';
import type { SandboxService } from '../../sandbox/sandbox.service';
import { startShell } from '../project/shell-launch';
import { buildBeforeServe, type ServeBuildDeps } from './serve-build';
import { ServeLog } from './serve-log';
import type { ExecResult, ServeExec } from './sign-in';

/** How long the app has to answer, and how often it is asked. */
const READY_WAIT_MS = 90_000;
const PROBE_INTERVAL_MS = 3_000;
const EXEC_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 15_000;
const SESSION_FILE = 'session.json';

/**
 * Asks the app for its page from inside the container, with the first of curl, wget and node that the image has. Any
 * answer counts, whatever its status: it means the app listens.
 */
const PROBE = `
if command -v curl >/dev/null 2>&1; then curl -sS -o /dev/null --max-time 10 "$1"
elif command -v wget >/dev/null 2>&1; then wget -q -O /dev/null -T 10 "$1"; code=$?; [ "$code" -eq 0 ] || [ "$code" -eq 8 ]
elif command -v node >/dev/null 2>&1; then node -e 'fetch(process.argv[1]).then(() => process.exit(0), () => process.exit(1))' "$1"
else echo 'the image has no curl, wget or node to ask the app' >&2; exit 127
fi`;

export interface ServeDeps extends ServeBuildDeps {
  sandbox: Pick<SandboxService, 'spawn' | 'run' | 'kill' | 'remove' | 'assertReady' | 'stats'>;
  /** Waits between two asks, which a halt ends; the clock's own time decides when to stop. */
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The names of the project's services running beside the app: `screens.url` may name one, which then answers instead of the serve container. */
  services?: readonly string[];
}

/** The app, served on the check network. */
export interface Served {
  /** The address of the container on the check network. */
  address: string;
  /** The app's base URL as the renderer reaches it: `screens.url` with the container's address as the host. */
  base: string;
  exec: ServeExec;
  /** The output of the serve command and of the commands run in the container, its end marked when it is cut. */
  log: () => string;
  session: { containerPath: string; hostPath: string };
}

type ServeOutcome<T> = { ok: true; value: T } | { ok: false; log: string };

function baseOn(url: string, address: string): string {
  const base = new URL(url);
  base.hostname = address;
  return base.toString();
}

function lines(text: string): string[] {
  return text === '' ? [] : text.replace(/\n$/, '').split('\n');
}

/** The container whose address answers for `screens.url`: the service its host names, else the serve container. */
function answeringContainer(deps: ServeDeps, network: CheckNetwork, serveContainer: string): string {
  const host = new URL(deps.screens.url).hostname;
  return deps.services?.includes(host) ? serviceContainer(network.name, host) : serveContainer;
}

/** What a docker command that failed says: its exit code, when it has one, and its message. */
function failureOf(error: unknown): ExecResult & { lines: string[] } {
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    typeof (cause as { code?: unknown } | undefined)?.code === 'number' ? (cause as { code: number }).code : 1;
  const text = error instanceof Error ? error.message : String(error);
  return { exitCode: code, tail: '', lines: lines(text) };
}

/**
 * Runs the project's `screens.build` first, when it names one, to its end. Then starts the project's check image on the
 * check network with `screens.serve`, waits until `screens.url` answers on the container's address, runs `use`, and in
 * every case kills the container and waits for it to end before it returns. The start wait begins only after the build.
 * A build that fails, a serve command that exits first, or an app that does not answer in time, is a failure with the
 * output.
 */
export async function serveOn<T>(
  network: CheckNetwork,
  deps: ServeDeps,
  use: (served: Served) => Promise<T>,
): Promise<ServeOutcome<T>> {
  const { root, sandbox, input, screens } = deps;
  const signal = deps.signal ?? haltSignal();
  const userId = sandboxUserId();
  const unit = `screens-${basename(deps.mount.hostPath)}${deps.index === undefined ? '' : `-${deps.index}`}`;
  const built = await buildBeforeServe({ ...deps, signal }, unit);
  if (!built.ok) {
    return built;
  }
  const tmp = await prepareRunTmp(runTmpDir(root, input.key, unit), userId, true);
  const log = new ServeLog(runLogPath(root, input.key, `${input.step}-screens-${deps.round}`));
  if (built.note) {
    log.add(built.note);
  }
  log.add(`$ ${screens.serve}`);
  const dockerAnswers = () => sandbox.assertReady(input.runtime);
  const child = await startShell(
    sandbox,
    {
      input: { ...input, step: `${input.step}-screens`, env: steadyServeEnv },
      launch: deps.launch,
      command: screens.serve,
      mount: deps.mount,
      phase: 'checks',
      statePath: agentStateDir(root, input.key, `checks-${unit}`),
      tmp,
      userId,
      network: network.name,
      place: deps.checkPlace?.place,
      cpuSlice: deps.checkPlace?.cpuSlice,
    },
    () => undefined,
    () => log.end(),
    signal,
  ).catch(async (error: unknown) => {
    signal?.throwIfAborted();
    throw await dockerFailure(dockerAnswers, `docker run ${deps.launch.image}`, error);
  });
  const start: { error?: Error } = {};
  let exited: number | null = null;
  const closed = new Promise<void>((resolve) => {
    child.once('error', (error: Error) => {
      log.add(`docker could not start: ${error.message}`);
      start.error = error;
      exited = 1;
      resolve();
    });
    child.once('close', (code: number | null) => {
      exited = code ?? 1;
      resolve();
    });
  });
  child.stdout?.on('data', (chunk: Buffer) => log.read(chunk));
  child.stderr?.on('data', (chunk: Buffer) => log.read(chunk));
  const name = child.containerName;
  const exec: ServeExec = async (command, env) => {
    const args = ['exec', ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`])];
    log.add(`$ ${command}`);
    let done: ExecResult & { lines: string[] };
    try {
      done = {
        exitCode: 0,
        tail: '',
        lines: lines(await sandbox.run([...args, name, 'sh', '-c', command], EXEC_TIMEOUT_MS, signal)),
      };
    } catch (error) {
      signal?.throwIfAborted();
      done = failureOf(error);
    }
    log.add(...done.lines, `exit ${done.exitCode}`);
    return { exitCode: done.exitCode, tail: log.tailOf(done.lines) };
  };
  try {
    const answers = answeringContainer(deps, network, name);
    const ready = await untilAnswering({ ...deps, signal, name, answers, network, exited: () => exited, log });
    if (!ready.ok) {
      if (start.error) {
        throw await dockerFailure(dockerAnswers, `docker run ${deps.launch.image}`, start.error);
      }
      return ready;
    }
    const served: Served = {
      address: ready.address,
      base: baseOn(screens.url, ready.address),
      exec,
      log: () => log.tail(),
      session: {
        containerPath: `/tmp/${SESSION_FILE}`,
        hostPath: join(tmp.hostPath, SESSION_FILE),
      },
    };
    return { ok: true, value: await use(served) };
  } finally {
    try {
      await sandbox.kill(name);
    } catch (error) {
      log.add(`docker kill ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    await closed;
    await log.end();
  }
}

interface Waiting extends ServeDeps {
  /** The serve container, which asks. */
  name: string;
  /** The container whose address it asks for. */
  answers: string;
  network: CheckNetwork;
  exited: () => number | null;
  log: ServeLog;
}

/** Asks the app once from inside the serve container, on the address of what answers: null when it answered, else why not. */
async function asked(w: Waiting, address: string): Promise<string | null> {
  const url = baseOn(w.screens.url, address);
  try {
    await w.sandbox.run(['exec', w.name, 'sh', '-c', PROBE, 'sh', url], PROBE_TIMEOUT_MS, w.signal);
    return null;
  } catch (error) {
    w.signal?.throwIfAborted();
    const text = error instanceof Error ? error.message : String(error);
    return `${url}: ${lines(text).at(-1) ?? 'no answer'}`;
  }
}

/** Asks the app on the address of what answers until it answers, the serve command exits, or the wait is over. */
async function untilAnswering(w: Waiting): Promise<{ ok: true; address: string } | { ok: false; log: string }> {
  const pause = w.pause ?? delay;
  const deadline = w.clock.now() + READY_WAIT_MS;
  let tried = 0;
  let last = 'the container had no address yet';
  for (;;) {
    tried += 1;
    const address = await untilSignal(w.network.addressOf(w.answers), w.signal).catch(() => {
      w.signal?.throwIfAborted();
      return null;
    });
    const failure = address === null ? null : await asked(w, address);
    if (address !== null && failure === null) {
      return { ok: true, address };
    }
    const code = w.exited();
    if (code !== null) {
      return { ok: false, log: `the serve command exited (exit ${code}) before the app answered:\n${w.log.tail()}` };
    }
    last = failure ?? last;
    if (w.clock.now() >= deadline) {
      const wait = `${READY_WAIT_MS / 1000} s`;
      return {
        ok: false,
        log: `the app did not answer within ${wait} (asked ${tried} times, last: ${last}):\n${w.log.tail()}`,
      };
    }
    await pause(PROBE_INTERVAL_MS, w.signal);
  }
}
