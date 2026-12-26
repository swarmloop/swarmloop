import type { AppConfig } from '../../config/env/env';
import type { Clock } from '../../core/clock';
import { readDefaultSettings } from '../../config/env/load-env';
import type { CpuSlice } from '../launch/types';
import type { SandboxLaunch } from '../launch/launch';
import type { DockerRunner } from '../containers/run-containers';
import { readDockerMachine } from '../containers/docker-machine';
import type { DockerMachine } from '../containers/docker-machine';
import { memoryCapOf } from './memory-cap';
import type { RoomSize } from './work-room';
import { agentSliceSize, CoreTurns } from './core-slices';
import { RendererCores } from './renderer-cores';

/** What Docker's machine allows each container: its kept reading, the memory cap and the cores. */
export class MachineLimits {
  private machineInfo: DockerMachine | undefined;
  private reading: Promise<DockerMachine | undefined> | undefined;
  private readonly coreTurns = new CoreTurns();
  private readonly heldCores = new Set<number>();
  private readonly rendererCores: RendererCores;

  constructor(
    private readonly docker: () => DockerRunner,
    private readonly config?: AppConfig,
    clock?: Clock,
  ) {
    const cdpUrl = config?.env.RENDERER_CDP_URL;
    this.rendererCores = new RendererCores(docker, cdpUrl ? new URL(cdpUrl).hostname : undefined, {
      clock,
      everyMs: config?.env.RECONCILE_MS,
    });
  }

  /** Drops the kept reading, so the next `machine()` asks Docker again. */
  forget(): void {
    this.machineInfo = undefined;
    this.reading = undefined;
  }

  /** Docker's CPUs and memory. Only an answer is kept, so an outage is tried again. */
  machine(): Promise<DockerMachine | undefined> {
    if (this.machineInfo) return Promise.resolve(this.machineInfo);
    if (!this.reading) {
      const reading = readDockerMachine((args, timeoutMs) => this.docker()(args, timeoutMs)).then((machine) => {
        if (this.reading === reading) {
          this.machineInfo = machine;
          this.reading = undefined;
        }
        return machine;
      });
      this.reading = reading;
    }
    return this.reading;
  }

  /** The kept answer of `machine()`; no docker call. */
  knownMachine(): DockerMachine | undefined {
    return this.machineInfo;
  }

  /** Docker's memory less the reserve, the same for every container. */
  async containerCap(): Promise<number | undefined> {
    return memoryCapOf(await this.machine(), this.reserveBytes());
  }

  /** What the room holds of Docker's machine, from the kept reading: the same memory as `containerCap` and the CPUs. Undefined while the machine is unknown. */
  knownRoom(): RoomSize | undefined {
    const machine = this.knownMachine();
    const totalBytes = memoryCapOf(machine, this.reserveBytes());
    return machine && totalBytes !== undefined ? { totalBytes, cpus: machine.cpus } : undefined;
  }

  private reserveBytes(): number {
    return (this.config?.env.RESERVE_MEMORY_GB ?? Number(readDefaultSettings().RESERVE_MEMORY_GB)) * 1024 ** 3;
  }

  /** The cores an agent or setup container may use: its share in turns, without the cores a browser check holds. A check's cores come from the check line. */
  coreSlice(given: Pick<SandboxLaunch, 'project' | 'checkPlace'>): CpuSlice | undefined {
    const parallel = this.config?.env.CHECKS_PARALLEL ?? Infinity;
    const machine = this.knownMachine();
    const size = agentSliceSize(machine?.cpus ?? 1, parallel);
    return this.coreTurns.sliceFor(machine, size, this.heldCores, given);
  }

  /**
   * Runs the renderer's browser on the held cores, or on all of Docker's cores when none is held. Never rejects. A
   * write docker cannot apply is tried again at the next try of the docker outage, with the holds as they are then.
   */
  pinRenderer(): Promise<void> {
    return this.rendererCores.pin(this.heldCores, async () => (await this.machine())?.cpus);
  }

  /** Waits for a renderer write in progress and refuses later ones. */
  close(): Promise<void> {
    return this.rendererCores.close();
  }

  /** The name of the renderer container, or undefined outside compose. Never rejects. */
  rendererContainer(): Promise<string | undefined> {
    return this.rendererCores.container();
  }

  /**
   * Keeps cores from the containers that start after this call and runs the renderer's browser on them, until the
   * returned function gives them back. It gives them back once, and the renderer is back on all cores when it ends.
   */
  async holdCores(cores: number[]): Promise<() => Promise<void>> {
    cores.forEach((core) => this.heldCores.add(core));
    await this.pinRenderer();
    let given = false;
    return async () => {
      if (!given) {
        given = true;
        cores.forEach((core) => this.heldCores.delete(core));
        await this.pinRenderer();
      }
    };
  }
}
