import { Injectable, Logger, Optional } from '@nestjs/common';
import { posix } from 'path';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { keptTail, runLogPath, type TailKeeper } from '../../core/output/run-logs';
import { delay } from '../../core/runtime/delay';
import { repoNames } from '../../git/repo-names';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { root } from '../../history/files/run-paths';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime';
import { CheckNetworks, type CheckNetwork } from '../../sandbox/containers/check-network';
import { ContainerGate } from '../../sandbox/containers/container-gate';
import { RENDER_PROXY_IP } from '../../sandbox/containers/egress';
import { FaketimeVolume } from '../../sandbox/images/faketime-volume';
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
  namedVolume,
  projectCodePath,
  repoVolume,
  serviceContainer,
  servicesUrl,
} from '../../sandbox/launch/service-names';
import { RENDER_SERVER_ADDRESS } from '../../sandbox/render/relay/listener';
import { STEADY_NOW } from '../../sandbox/render/steady-page';
import { SandboxService } from '../../sandbox/sandbox.service';
import type { ServicesConfig } from '../project/types';
import { openCallHandler } from './call-handler';
import { readCompose } from './compose-read';
import { planServices } from './compose-plan';
import { copyFilesIn, type FileMount } from './copy-in';
import { failingAs, ServicesFailed } from './failed';
import { pathKind, withFolderTar, type RepositoryAt } from './repository-paths';
import { ServiceExec } from './service-exec';
import { serviceImage } from './service-images';
import { startServices } from './service-start';

/** What a step or check asks of its services: the compose file and the services of it to run, in the tree under test. */
export interface ServicesInput {
  key: string;
  step: string;
  attemptId: string;
  services?: ServicesConfig;
  /** The tree under test: the repository on the server and the commit its paths and builds are read at. */
  repo: RepositoryAt;
  /** The cores, weight and memory of what the services serve. They take none of their own. */
  served: ServiceRunContext['served'];
}

interface CheckServicesInput extends ServicesInput {
  network: CheckNetwork;
}

interface AgentServicesInput extends ServicesInput {
  runtime: RuntimeName;
  onPaused: () => void;
  onWait: (text: string) => void;
}

/** What the work sees of its running services. */
export interface ServicesScope {
  /** The address of each service's container on the network, for the lease of a render. */
  addresses: string[];
  launch: NonNullable<ProjectLaunch['services']>;
}

/** The repository paths of a plan as the start needs them: files to copy in, and the folders that fill volumes. */
interface PlannedMounts {
  plan: ServicePlan;
  files: FileMount[];
  /** The folders to fill: the volume and the repository path it takes. */
  folders: { volume: string; path: string }[];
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
 */
@Injectable()
export class ProjectServices {
  private readonly logger = new Logger(ProjectServices.name);
  private readonly toolsImage = imageName('service-tools');
  private readonly faketime: FaketimeVolume;

  constructor(
    private readonly sandbox: SandboxService,
    private readonly networks: CheckNetworks,
    private readonly gate: ContainerGate,
    private readonly checkouts: CheckoutRepository,
    private readonly documents: DocumentRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
    @Optional() private readonly pause: (ms: number) => Promise<void> = delay,
  ) {
    this.faketime = new FaketimeVolume((args, timeoutMs) => this.sandbox.run(args, timeoutMs), this.toolsImage);
  }

  /**
   * Runs `use` with the services started on `network`, the network of a check. With no services it calls `use(undefined)`
   * and starts nothing. Everything the start made is removed when `use` ends, also on failure.
   */
  async withServices<T>(input: CheckServicesInput, use: (scope: ServicesScope | undefined) => Promise<T>): Promise<T> {
    if (!input.services || Object.keys(input.services.use).length === 0) {
      return use(undefined);
    }
    const teardown = new Teardown(this.logger);
    try {
      const scope = await this.start(input, input.services, teardown).catch(async (error: unknown) => {
        throw await this.outageOr(error);
      });
      return await use(scope);
    } finally {
      await teardown.run();
    }
  }

  /**
   * The same for the agent of a step: it takes the agent's place first, then makes the step's services network, so the
   * agent and its services are one start; the agent's own launches inside take no second place.
   */
  async withAgentServices<T>(
    input: AgentServicesInput,
    use: (scope: ServicesScope | undefined) => Promise<T>,
  ): Promise<T> {
    if (!input.services || Object.keys(input.services.use).length === 0) {
      return use(undefined);
    }
    const release = await this.gate.admit(input.onPaused, input.key, { step: input.step, onWait: input.onWait });
    try {
      return await this.networks.withNetwork(
        `${input.key}-${input.step}`,
        input.runtime,
        (network) =>
          this.withServices({ ...input, network }, (scope) =>
            use(scope && { ...scope, launch: { ...scope.launch, network: network.name } }),
          ),
        SERVICES_NETWORK_PREFIX,
      );
    } finally {
      release();
    }
  }

  private async start(input: CheckServicesInput, services: ServicesConfig, teardown: Teardown): Promise<ServicesScope> {
    const { repo, network } = input;
    const logAt = (what: string) =>
      runLogPath(root(this.config), input.key, `${network.name}-${what.replace(/[^\w.-]+/g, '-')}`);
    const keep: TailKeeper = (what, text) => keptTail(text, logAt(what));
    const read = { sandbox: this.sandbox, image: this.toolsImage, userId: sandboxUserId(), keep };
    const project = await readCompose(read, {
      repoPath: repo.path,
      file: services.compose,
      names: Object.keys(services.use),
    });
    const planned = await this.mountsOf(repo, network.name, planServices(project, services.use));
    const plans = planned.map((one) => one.plan);
    const images = await this.imagesOf(plans, input);
    const clocked = plans.find((plan) => plan.clock);
    const faketimeVolume = clocked ? await failingAs(clocked.name, () => this.faketime.ensure()) : '';
    const volumes = new ServiceVolumes({
      docker: (args, timeoutMs) => this.sandbox.run(args, timeoutMs),
      spawn: (args) => this.sandbox.spawnDocker(args),
      toolsImage: this.toolsImage,
      keep,
    });
    // The services take the memory of what they serve, as every other container of the project does.
    const served = { ...input.served, memoryCapBytes: input.served.memoryCapBytes ?? (await this.sandbox.memoryCap()) };
    teardown.add('removing the volumes of the services', async () => {
      const left = await volumes.removeVolumes(network.name);
      if (left.length > 0) {
        this.logger.warn(`volumes left to the next sweep: ${left.join(', ')}`);
      }
    });
    await this.createVolumes(volumes, input, planned, images);
    teardown.add('removing the containers of the services', () => this.removeContainers(network.name, plans));
    const files = new Map(planned.map((one) => [one.plan.name, one.files]));
    const context = (plan: ServicePlan): ServiceRunContext => ({
      network: network.name,
      image: images.get(plan.name) ?? '',
      runKey: input.key,
      step: input.step,
      attemptId: input.attemptId,
      faketimeVolume,
      served,
    });
    await startServices(
      {
        docker: (args, timeoutMs) => this.sandbox.run(args, timeoutMs),
        spawnDocker: (args) => this.sandbox.spawnDocker(args),
        addressOf: (container) => network.addressOf(container),
        clock: this.clock,
        pause: this.pause,
        copyIn: (plan, container) => copyFilesIn(this.sandbox, repo, plan.name, container, files.get(plan.name) ?? []),
        logFile: logAt,
      },
      plans,
      context,
    );
    return this.openCall(network, plans, teardown);
  }

  /**
   * Looks each repository path of a plan up at the commit. A file leaves the mounts and is copied in; a folder is
   * filled into a volume, and one at the target of the service's `code` fills the copy itself.
   */
  private async mountsOf(repo: RepositoryAt, network: string, plans: ServicePlan[]): Promise<PlannedMounts[]> {
    const planned: PlannedMounts[] = [];
    for (const plan of plans) {
      const kept: ServicePlan['repoMounts'] = [];
      const one: PlannedMounts = { plan, files: [], folders: [] };
      for (const mount of plan.repoMounts) {
        if ((await pathKind(repo, plan.name, mount.path)) === 'file') {
          one.files.push({ path: mount.path, target: mount.target });
        } else if (mount.target === plan.code) {
          one.folders.push({ volume: codeVolume(network, plan.name), path: mount.path });
        } else {
          one.folders.push({ volume: repoVolume(network, plan.name, kept.length), path: mount.path });
          kept.push(mount);
        }
      }
      planned.push({ ...one, plan: { ...plan, repoMounts: kept } });
    }
    return planned;
  }

  /** The image of each service, one build or pull each: before any volume, so a build that fails leaves nothing behind. */
  private async imagesOf(plans: ServicePlan[], input: CheckServicesInput): Promise<Map<string, string>> {
    const { repo, key } = input;
    const deps = {
      docker: (args: string[], timeoutMs?: number) => this.sandbox.run(args, timeoutMs),
      pathOf: (name: string) => this.checkouts.pathOf(name),
      // The `repos` document of the run: the repositories a `use` entry may build in.
      repositories: async () => repoNames((await this.documents.latestBody(key, 'repos')) ?? ''),
    };
    const images = new Map<string, string>();
    for (const plan of plans) {
      images.set(plan.name, await serviceImage(deps, plan, repo));
    }
    return images;
  }

  /**
   * The volumes of the services: the repository folders, the named volumes, the copies of code and the clock file. A
   * volume that cannot be made is a failure of the service it is for.
   */
  private async createVolumes(
    volumes: ServiceVolumes,
    input: CheckServicesInput,
    planned: PlannedMounts[],
    images: Map<string, string>,
  ): Promise<void> {
    const { repo, network } = input;
    for (const { plan, folders } of planned) {
      for (const { volume, path } of folders) {
        await failingAs(plan.name, () =>
          withFolderTar(repo, path, (tar) => volumes.fillFromTar(network.name, volume, tar)),
        );
      }
    }
    const named = new Map(planned.flatMap(({ plan }) => plan.namedVolumes.map((volume) => [volume.name, plan.name])));
    for (const [name, service] of named) {
      await failingAs(service, () => volumes.createNamed(network.name, namedVolume(network.name, name)));
    }
    for (const { plan, folders } of planned) {
      const volume = codeVolume(network.name, plan.name);
      if (plan.code !== undefined && !folders.some((folder) => folder.volume === volume)) {
        const { code } = plan;
        await failingAs(plan.name, () => volumes.createCopy(network.name, volume, images.get(plan.name) ?? '', code));
      }
    }
    const clocked = planned.find(({ plan }) => plan.clock);
    if (clocked) {
      await failingAs(clocked.plan.name, () => volumes.createClock(network.name, STEADY_NOW));
    }
  }

  /** Opens the call: a handler bound to these services, and the door of the egress proxy that leads to it. */
  private async openCall(network: CheckNetwork, plans: ServicePlan[], teardown: Teardown): Promise<ServicesScope> {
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
    const door = await network.egressAddress();
    const opened = await network.egress.openServiceDoor({ door, target: handler.target });
    teardown.add('releasing the call door', () => Promise.resolve(opened.release()));
    const addresses = await Promise.all([...containers.values()].map((container) => network.addressOf(container)));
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

  /** `docker rm -f` of every service's container; one that was never created, or cannot be removed, is left to the next sweep by label. */
  private async removeContainers(network: string, plans: ServicePlan[]): Promise<void> {
    for (const plan of plans) {
      await this.sandbox.run(['rm', '-f', serviceContainer(network, plan.name)]).catch(() => '');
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
