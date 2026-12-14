import type { AppConfig } from '../../config/env/env';
import { readDefaultSettings } from '../../config/env/load-env';
import type { CpuSlice } from '../launch/types';
import type { SandboxLaunch } from '../launch/launch';
import type { DockerRunner } from '../containers/run-containers';
import { readDockerMachine } from '../containers/docker-machine';
import type { DockerMachine } from '../containers/docker-machine';
import { memoryCapOf } from './memory-cap';
import { agentSliceSize, CoreTurns } from './core-slices';

/** What Docker's machine allows each container: its kept reading, the memory cap and the cores. */
export class MachineLimits {
  private machineInfo: DockerMachine | undefined;
  private reading: Promise<DockerMachine | undefined> | undefined;
  private readonly coreTurns = new CoreTurns();
  private readonly heldCores = new Set<number>();

  constructor(
    private readonly docker: () => DockerRunner,
    private readonly config?: AppConfig,
  ) {}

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
    return memoryCapOf(
      await this.machine(),
      (this.config?.env.RESERVE_MEMORY_GB ?? Number(readDefaultSettings().RESERVE_MEMORY_GB)) * 1024 ** 3,
    );
  }

  /** The cores an agent or setup container may use: its share in turns, without the cores a browser check holds. A check's cores come from the check line. */
  coreSlice(given: Pick<SandboxLaunch, 'project' | 'checkPlace'>): CpuSlice | undefined {
    const parallel = this.config?.env.CHECKS_PARALLEL ?? Number(readDefaultSettings().CHECKS_PARALLEL);
    const machine = this.knownMachine();
    const size = agentSliceSize(machine?.cpus ?? 1, parallel);
    return this.coreTurns.sliceFor(machine, size, this.heldCores, given);
  }

  /** Keeps cores from the containers that start after this call, until the returned function gives them back. It gives them back once. */
  holdCores(cores: number[]): () => void {
    cores.forEach((core) => this.heldCores.add(core));
    let given = false;
    return () => {
      if (!given) {
        given = true;
        cores.forEach((core) => this.heldCores.delete(core));
      }
    };
  }
}
