import { Injectable, Logger, Optional } from '@nestjs/common';
import { basename, posix } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { HaltedRuns, untilSignal } from '../../core/errors/halted-runs';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { markedInterval } from '../../core/output/entered-marks';
import { keptTail, runLogPath, type TailKeeper } from '../../core/output/run-logs';
import { SAMPLE_MS } from '../../core/runtime/awake-time';
import { delay } from '../../core/runtime/delay';
import { repoNames } from '../../git/repo-names';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { root } from '../../history/files/run-paths';
import { KeptNeedsRepository } from '../../history/stats/kept-needs.repository';
import type { WorkKey } from '../../history/stats/kept-needs';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import { CheckNetworks, type CheckNetwork } from '../../sandbox/containers/check-network';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { containerSampler } from '../../sandbox/containers/container-sampler';
import { RENDER_PROXY_IP } from '../../sandbox/containers/egress';
import { imageName } from '../../sandbox/images/image-resolver';
import { ServiceVolumes } from '../../sandbox/images/service-volumes';
import { sandboxUserId, type ProjectLaunch } from '../../sandbox/launch/launch';
import type { ServicePlan, ServiceRunContext } from '../../sandbox/launch/service-args';
import {
  CLOCK_PATH,
  SERVICES_NETWORK_PREFIX,
  SERVICES_URL_ENV,
  clockVolume,
  codeVolume,
  projectCodePath,
  serviceContainer,
  servicesUrl,
} from '../../sandbox/launch/service-names';
import type { WorkNeed } from '../../sandbox/limits/work-room';
import { RENDER_SERVER_ADDRESS } from '../../sandbox/render/relay/listener';
import { SandboxService } from '../../sandbox/sandbox.service';
import type { ServicesConfig } from '../project/types';
import { openCallHandler } from './call/handler';
import { ServiceExec } from './call/exec';
import { needWithServices, type ServicesInput } from './check-input';
import { imagesOf } from './compose/images';
import { planServices } from './compose/plan';
import { readCompose } from './compose/read';
import { copyFilesIn } from './copy-in';
import { ServicesFailed } from './failed';
import { mountsOf, createVolumes } from './mounts';
import type { RepositoryAt } from './repository-paths';
import { startServices } from './service-start';

interface CheckServicesInput extends ServicesInput {
  network: CheckNetwork;
}

interface AgentServicesInput extends ServicesInput {
  runtime: RuntimeName;
  onPaused: () => void;
  onWait: (text: string) => void;
  /** The run's projects as stored: the repository of the agent's kept need. */
  projects?: string;
}

/** What the work sees of its running services. */
export interface ServicesScope {
  /** The address of each service's container on the network, for the lease of a render. */
  addresses: string[];
  launch: NonNullable<ProjectLaunch['services']>;
  /** The start the agent and its services are one of: the agent's own launches join it. */
  start?: string;
}

/**
 * A services failure that no step named the origin of is read from the repository under test at its commit, and the
 * compose file. Any other error passes unchanged.
 */
function withOriginOf(error: unknown, repo: RepositoryAt, compose: string): unknown {
  return error instanceof ServicesFailed && error.origin === undefined
    ? new ServicesFailed(error.detail, error.service, {
        repository: basename(repo.path),
        commit: repo.commit,
        path: compose,
      })
    : error;
}

/** The kept need of a service: the repository under test and the name of the service. */
export function serviceKey(repo: RepositoryAt, name: string): WorkKey {
  return { repository: basename(repo.path), kind: 'service', name };
}

/** What a step ends with: each undo is run last in, first out, and one that fails is logged, never thrown. */
class Teardown {
  private readonly undos: { what: string; undo: () => Promise<void> }[] = [];

  constructor(private readonly logger: Logger) {}

  add(what: string, undo: () => Promise<void>): void {
    this.undos.push({ what, undo });
  }

  async run(): Promise<void> {
    for (const { what, undo } of this.undos.reverse()) {
      try {
        await undo();
      } catch (error) {
        this.logger.warn(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

/**
 * The one start of a project's services beside its work: build or pull, create, copy in, start in order, wait, serve
 * the call and tear down. It never runs `docker compose up`: the server starts every container itself.
 * The start and the call wait on the run's halt: a halt ends them with its reason, and the teardown runs without it.
 */
@Injectable()
export class ProjectServices {
  private readonly logger = new Logger(ProjectServices.name);
  private readonly toolsImage = imageName('service-tools');

  constructor(
    private readonly sandbox: SandboxService,
    private readonly networks: CheckNetworks,
    private readonly gate: ContainerGate,
    private readonly checkouts: CheckoutRepository,
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly keptNeeds: KeptNeedsRepository,
    @Optional() private readonly pause: (ms: number, signal?: AbortSignal) => Promise<void> = delay,
    @Optional() private readonly haltedRuns?: HaltedRuns,
  ) {}

  /**
   * Runs `use` with the services started on `network`, the network of a check. With no services, or none selected, it
   * calls `use(undefined)` and starts nothing. Everything the start made is removed when `use` ends, also on failure.
   */
  async withServices<T>(input: CheckServicesInput, use: (scope: ServicesScope | undefined) => Promise<T>): Promise<T> {
    const { services, selected } = input;
    if (!services || (selected ?? Object.keys(services.use)).length === 0) {
      return use(undefined);
    }
    const signal = this.haltedRuns?.signal(input.key);
    const teardown = new Teardown(this.logger);
    try {
      const scope = await this.start(input, services, teardown, signal).catch(async (error: unknown) => {
        // A halt is the step's end, whatever the start had failed with: it is never a failed service or a docker outage.
        signal?.throwIfAborted();
        throw withOriginOf(await this.outageOr(error), input.repo, services.compose);
      });
      return await use(scope);
    } finally {
      await teardown.run();
    }
  }

  /**
   * The same for the agent of a step: it takes the agent's place first, with the summed need of the agent and its
   * services, then makes the step's services network, so the agent and its services are one start that starts whole or
   * waits with none; the agent's own launches inside take no second place.
   */
  async withAgentServices<T>(
    input: AgentServicesInput,
    use: (scope: ServicesScope | undefined) => Promise<T>,
  ): Promise<T> {
    if (!input.services || Object.keys(input.services.use).length === 0) {
      return use(undefined);
    }
    const start = `${input.key}/${input.step}/services`;
    const need = await this.startNeed(input, input.services);
    const release = await this.gate.admit(input.onPaused, input.key, {
      step: input.step,
      onWait: input.onWait,
      need,
      start,
    });
    try {
      return await this.networks.withNetwork(
        `${input.key}-${input.step}`,
        input.runtime,
        (network) =>
          this.withServices({ ...input, network, start }, (scope) =>
            use(scope && { ...scope, start, launch: { ...scope.launch, network: network.name } }),
          ),
        SERVICES_NETWORK_PREFIX,
      );
    } finally {
      release();
    }
  }

  /** The agent's need and the need of each service it uses, summed: services take memory and no cores of their own. */
  private async startNeed(input: AgentServicesInput, services: ServicesConfig): Promise<WorkNeed> {
    const agent: WorkKey = { repository: input.projects ?? '', kind: 'agent', name: input.step };
    const used = Object.keys(services.use).map((name) => serviceKey(input.repo, name));
    await this.keptNeeds.load([agent, ...used]);
    return needWithServices(this.keptNeeds, agent, used, true);
  }

  private async start(
    input: CheckServicesInput,
    services: ServicesConfig,
    teardown: Teardown,
    signal: AbortSignal | undefined,
  ): Promise<ServicesScope> {
    const { repo, network } = input;
    const logAt = (what: string) =>
      runLogPath(root(this.config), input.key, `${network.name}-${what.replace(/[^\w.-]+/g, '-')}`);
    const keep: TailKeeper = (what, text) => keptTail(text, logAt(what));
    const read = { sandbox: this.sandbox, image: this.toolsImage, userId: sandboxUserId(), keep, signal };
    const project = await readCompose(read, {
      repoPath: repo.path,
      file: services.compose,
      names: Object.keys(services.use),
      runKey: input.key,
      step: input.step,
      attemptId: input.attemptId,
    });
    const planned = await mountsOf(repo, network.name, planServices(project, services.use, input.selected));
    const plans = planned.map((one) => one.plan);
    const images = await imagesOf(
      {
        docker: (args, timeoutMs) => this.sandbox.run(args, timeoutMs, signal),
        keep,
        pathOf: (name) => this.checkouts.pathOf(name),
        // The `repos` document of the run: the repositories a `use` entry may build in.
        repositories: async () => repoNames((await this.documents.latestBody(input.key, 'repos')) ?? ''),
        signal,
      },
      plans,
      repo,
      services.compose,
    );
    const volumes = new ServiceVolumes({
      docker: (args, timeoutMs, halt) => this.sandbox.run(args, timeoutMs, halt),
      spawn: (args) => this.sandbox.spawnDocker(args),
      toolsImage: this.toolsImage,
      keep,
      signal,
    });
    // The services take the memory of what they serve, as every other container of the project does.
    const served = {
      ...input.served,
      memoryCapBytes: input.served.memoryCapBytes ?? (await untilSignal(this.sandbox.memoryCap(), signal)),
    };
    teardown.add('removing the volumes of the services', async () => {
      const left = await volumes.removeVolumes(network.name);
      if (left.length > 0) {
        this.logger.warn(`volumes left to the next sweep: ${left.join(', ')}`);
      }
    });
    await createVolumes(volumes, input, planned, images, signal);
    teardown.add('removing the containers of the services', () => this.removeContainers(network.name, plans));
    const files = new Map(planned.map((one) => [one.plan.name, one.files]));
    const context = (plan: ServicePlan): ServiceRunContext => ({
      network: network.name,
      image: images.get(plan.name) ?? '',
      runKey: input.key,
      step: input.step,
      attemptId: input.attemptId,
      served,
    });
    await startServices(
      {
        docker: (args, timeoutMs) => this.sandbox.run(args, timeoutMs, signal),
        spawnDocker: (args) => this.sandbox.spawnDocker(args, { signal }),
        addressOf: (container) => untilSignal(network.addressOf(container), signal),
        clock: this.clock,
        pause: (ms) => this.pause(ms, signal),
        copyIn: (plan, container) =>
          copyFilesIn(this.sandbox, repo, plan.name, container, files.get(plan.name) ?? [], signal),
        logFile: logAt,
      },
      plans,
      context,
    );
    this.sampleServices(input, plans, teardown);
    return this.openCall(network, plans, teardown, signal);
  }

  /**
   * Counts each service container under the start it serves and samples it, so the room sees its memory and the visit
   * keeps its peak. Both end with the services, also when the work fails.
   */
  private sampleServices(input: CheckServicesInput, plans: ServicePlan[], teardown: Teardown): void {
    const containers: string[] = [];
    const timers: NodeJS.Timeout[] = [];
    for (const plan of plans) {
      const container = serviceContainer(input.network.name, plan.name);
      this.sandbox.work.start(container, 'service', input.start ? { start: input.start } : {});
      containers.push(container);
      const take = containerSampler(this.sandbox, this.clock, container, `service ${plan.name}`, (sample) =>
        input.peaks?.note(serviceKey(input.repo, plan.name), sample),
      );
      take();
      timers.push(markedInterval('service sample', take, SAMPLE_MS));
    }
    teardown.add('ending the samples of the services', () => {
      timers.forEach((timer) => clearInterval(timer));
      containers.forEach((container) => this.sandbox.work.end(container));
      return Promise.resolve();
    });
  }

  /** Opens the call: a handler bound to these services, and the door of the egress proxy that leads to it. */
  private async openCall(
    network: CheckNetwork,
    plans: ServicePlan[],
    teardown: Teardown,
    signal: AbortSignal | undefined,
  ): Promise<ServicesScope> {
    const containers = new Map(plans.map((plan) => [plan.name, serviceContainer(network.name, plan.name)]));
    const handler = await openCallHandler({
      services: containers,
      bind: RENDER_SERVER_ADDRESS,
      allowFrom: RENDER_PROXY_IP,
      exec: new ServiceExec({
        spawn: (args) => this.sandbox.spawnDocker(args),
        docker: (args, timeoutMs) => this.sandbox.run(args, timeoutMs),
      }),
    }).catch((error: unknown) => {
      throw new ServicesFailed(
        `the call into the services could not be opened:\n${error instanceof Error ? error.message : String(error)}`,
      );
    });
    teardown.add('closing the call handler', () => handler.close());
    const door = await untilSignal(network.egressAddress(), signal);
    const pendingDoor = network.egress.openServiceDoor({ door, target: handler.target });
    const opened = await untilSignal(pendingDoor, signal).catch((error: unknown) => {
      // A door that opens after the halt is released at once: nothing it opened stays.
      void pendingDoor.then(
        (late) => late.release(),
        () => undefined,
      );
      throw error;
    });
    teardown.add('releasing the call door', () => Promise.resolve(opened.release()));
    const addresses = await untilSignal(
      Promise.all([...containers.values()].map((container) => network.addressOf(container))),
      signal,
    );
    const copies = plans.flatMap((plan) =>
      plan.code === undefined
        ? []
        : [{ volume: codeVolume(network.name, plan.name), containerPath: projectCodePath(plan.name) }],
    );
    const clock = plans.some((plan) => plan.clock)
      ? [{ volume: clockVolume(network.name), containerPath: posix.dirname(CLOCK_PATH) }]
      : [];
    return {
      addresses,
      launch: {
        hosts: [...containers.keys(), door],
        env: [{ name: SERVICES_URL_ENV, value: servicesUrl(door) }],
        volumes: [...copies, ...clock],
      },
    };
  }

  /** `docker rm -f -v` of every service's container; one that was never created, or cannot be removed, is left to the next sweep by label. */
  private async removeContainers(network: string, plans: ServicePlan[]): Promise<void> {
    for (const plan of plans) {
      await this.sandbox.run(['rm', '-f', '-v', serviceContainer(network, plan.name)]).catch(() => '');
    }
  }

  /** A start that failed while docker does not answer says nothing of the services: it is the docker wait. */
  private async outageOr(error: unknown): Promise<unknown> {
    if (await this.sandbox.dockerAnswers()) {
      return error;
    }
    return new SwarmloopError('docker is not running', {
      code: ERROR_CODES.DOCKER_UNAVAILABLE,
      category: 'environment',
    });
  }
}
