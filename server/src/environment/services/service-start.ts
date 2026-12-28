import type { ChildProcess } from 'child_process';
import type { Clock } from '../../core/clock';
import { EGRESS_CONTAINER } from '../../sandbox/containers/egress';
import { serviceCreateArgs, type ServicePlan, type ServiceRunContext } from '../../sandbox/launch/service-args';
import { serviceContainer } from '../../sandbox/launch/service-names';
import type { DockerRunner } from '../../sandbox/sandbox.service';
import { ServeLog } from '../screens/serve-log';
import { failingAs, ServicesFailed } from './failed';

/** The one limit every service has to be ready in, from its start. A slow start fits it, which the 90 s of a served app does not. */
export const SERVICE_READY_WAIT_MS = 300_000;
const PROBE_INTERVAL_MS = 3_000;
const PROBE_TIMEOUT_MS = 15_000;
const LOG_TIMEOUT_MS = 15_000;

/** Opens a TCP connection to argv[1]:argv[2] and exits 0 on connect, 1 on an error or after 2 s. */
const CONNECT = `const s=require('net').connect({host:process.argv[1],port:Number(process.argv[2])});s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),2000)`;

export interface ServiceStartDeps {
  docker: DockerRunner;
  /** Starts a docker command that streams its output (SandboxService.spawnDocker). */
  spawnDocker: (args: string[]) => ChildProcess;
  /** The address of a container on the network of its services. */
  addressOf: (container: string) => Promise<string>;
  clock: Clock;
  /** Waits between two probes; the clock's own time decides when to stop. */
  pause: (ms: number) => Promise<void>;
  /** Copies the single files of a service into its created container, before it starts. */
  copyIn: (plan: ServicePlan, container: string) => Promise<void>;
  /** The run log file that takes the whole log of a service that fails, which is removed with its container. */
  logFile: (service: string) => string;
}

/** What `docker inspect` says of a container's state. */
interface ContainerState {
  Status?: string;
  Running?: boolean;
  ExitCode?: number;
  Health?: { Status?: string };
}

/** The plans in `dependsOn` order, a service after what it depends on, otherwise in the order of the plans. */
function orderedByDependsOn(plans: ServicePlan[]): ServicePlan[] {
  const byName = new Map(plans.map((plan) => [plan.name, plan]));
  const ordered: ServicePlan[] = [];
  const visit = (plan: ServicePlan, trail: string[]): void => {
    if (ordered.includes(plan)) {
      return;
    }
    if (trail.includes(plan.name)) {
      throw new ServicesFailed(
        `service ${plan.name} did not start:\nits depends_on runs in a circle: ${[...trail, plan.name].join(' -> ')}`,
        plan.name,
      );
    }
    for (const { service } of plan.dependsOn) {
      const dependency = byName.get(service);
      if (!dependency) {
        throw new ServicesFailed(
          `service ${plan.name} did not start:\nit depends on ${service}, which the services do not include`,
          plan.name,
        );
      }
      visit(dependency, [...trail, plan.name]);
    }
    ordered.push(plan);
  };
  plans.forEach((plan) => visit(plan, []));
  return ordered;
}

/**
 * The end of a container's log, from the whole of it, which goes to a run log file, with a first line that says how
 * many lines are left out and where the whole is. A `docker logs` that does not end in time is stopped and says so.
 */
async function logOf(deps: ServiceStartDeps, plan: ServicePlan, container: string): Promise<string> {
  const log = new ServeLog(deps.logFile(plan.name));
  await new Promise<void>((resolve) => {
    let done = false;
    const child = deps.spawnDocker(['logs', container]);
    const end = (note: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (note !== '') log.add(note);
      resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      end(`(the log is cut: docker did not end within ${LOG_TIMEOUT_MS / 1000} s)`);
    }, LOG_TIMEOUT_MS);
    const take = (chunk: Buffer) => {
      if (!done) log.read(chunk);
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.once('error', (error: Error) => end(`(the log could not be read: ${error.message})`));
    child.once('close', () => end(''));
  });
  await log.end();
  return log.tail();
}

async function failure(
  deps: ServiceStartDeps,
  plan: ServicePlan,
  container: string,
  what: string,
): Promise<ServicesFailed> {
  const log = (await logOf(deps, plan, container)).trim();
  return new ServicesFailed(
    `service ${plan.name} ${what}\nthe end of its log:\n${log === '' ? '(its log is empty)' : log}`,
    plan.name,
  );
}

async function stateOf(deps: ServiceStartDeps, container: string): Promise<ContainerState> {
  return JSON.parse(await deps.docker(['inspect', '--format', '{{json .State}}', container])) as ContainerState;
}

/** True when a TCP connection to the container's port succeeds, asked from the egress proxy's container on the network. */
async function portAnswers(deps: ServiceStartDeps, container: string, port: number): Promise<boolean> {
  try {
    const address = await deps.addressOf(container);
    await deps.docker(['exec', EGRESS_CONTAINER, 'node', '-e', CONNECT, address, String(port)], PROBE_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the service is ready by its rule, or has exited 0 when `completes` (a dependent awaits that). */
async function untilReady(
  deps: ServiceStartDeps,
  plan: ServicePlan,
  container: string,
  completes: boolean,
): Promise<void> {
  const deadline = deps.clock.now() + SERVICE_READY_WAIT_MS;
  const limit = `${SERVICE_READY_WAIT_MS / 1000} s`;
  for (;;) {
    const state = await stateOf(deps, container);
    const exited = state.Status === 'exited' || state.Status === 'dead';
    if (exited && completes && state.ExitCode === 0) {
      return;
    }
    if (exited) {
      throw await failure(deps, plan, container, `did not start: it exited with code ${state.ExitCode ?? 'none'}`);
    }
    if (state.Health?.Status === 'unhealthy') {
      throw await failure(deps, plan, container, 'did not start: it is unhealthy');
    }
    const { ready } = plan;
    const answers =
      !completes &&
      (ready.kind === 'healthy'
        ? state.Health?.Status === 'healthy'
        : ready.kind === 'running'
          ? state.Running === true
          : state.Running === true && (await portAnswers(deps, container, ready.port)));
    if (answers) {
      return;
    }
    if (deps.clock.now() >= deadline) {
      const what =
        !completes && ready.kind === 'port'
          ? `did not answer on port ${ready.port} within ${limit}`
          : `did not start within ${limit}`;
      throw await failure(deps, plan, container, what);
    }
    await deps.pause(PROBE_INTERVAL_MS);
  }
}

/**
 * Starts the services one after another in `depends_on` order: create, copy in the single files, start, then wait until
 * the service is ready (or has exited 0, for one that a dependent awaits with service_completed_successfully), so a
 * dependent starts only when what it depends on is ready. A service that exits, is unhealthy or is not ready within
 * SERVICE_READY_WAIT_MS fails with the tail of its log.
 */
export async function startServices(
  deps: ServiceStartDeps,
  plans: ServicePlan[],
  contextOf: (plan: ServicePlan) => ServiceRunContext,
): Promise<void> {
  const completed = new Set(
    plans.flatMap((plan) =>
      plan.dependsOn.filter((one) => one.condition === 'service_completed_successfully').map((one) => one.service),
    ),
  );
  for (const plan of orderedByDependsOn(plans)) {
    const context = contextOf(plan);
    const container = serviceContainer(context.network, plan.name);
    await failingAs(plan.name, async () => {
      await deps.docker(serviceCreateArgs(plan, context));
      await deps.copyIn(plan, container);
      await deps.docker(['start', container]);
      await untilReady(deps, plan, container, completed.has(plan.name));
    });
  }
}
