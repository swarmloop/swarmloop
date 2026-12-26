import { Injectable } from '@nestjs/common';
import type { RoomWork, RunningContainer, WorkKind, WorkNeed } from '../limits/work-room';

/** What runs now: the containers by kind and the sum of their last samples. Services and the renderer are not in it. */
interface WorkLoad {
  agents: number;
  checks: number;
  setups: number;
  cpuPercent: number;
  memoryBytes: number;
}

type Listener = (event: 'sample' | 'end') => void;

/** The sandbox containers that run for work, each with its last sample and the start it belongs to. */
@Injectable()
export class RunningWork implements RoomWork {
  private readonly held = new Map<string, RunningContainer>();
  private readonly listeners = new Set<Listener>();

  /** `link` names the start the container belongs to, and what that start needs. */
  start(containerName: string, kind: WorkKind, link: { start?: string; need?: WorkNeed } = {}): void {
    this.held.set(containerName, { kind, ...link, cpuPercent: 0, rssBytes: 0 });
  }

  /** Keeps the last sample of a known container and tells the listeners; an unknown name changes nothing. */
  sample(containerName: string, sample: { cpuPercent: number; rssBytes: number }): void {
    const entry = this.held.get(containerName);
    if (entry) {
      entry.cpuPercent = sample.cpuPercent;
      entry.rssBytes = sample.rssBytes;
      this.tell('sample');
    }
  }

  end(containerName: string): void {
    if (this.held.delete(containerName)) {
      this.tell('end');
    }
  }

  containers(): RunningContainer[] {
    return [...this.held.values()];
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  load(): WorkLoad {
    const load: WorkLoad = { agents: 0, checks: 0, setups: 0, cpuPercent: 0, memoryBytes: 0 };
    for (const entry of this.held.values()) {
      if (entry.kind === 'service' || entry.kind === 'renderer') {
        continue;
      }
      if (entry.kind === 'agent') {
        load.agents += 1;
      } else if (entry.kind === 'check') {
        load.checks += 1;
      } else {
        load.setups += 1;
      }
      load.cpuPercent += entry.cpuPercent;
      load.memoryBytes += entry.rssBytes;
    }
    return load;
  }

  private tell(event: 'sample' | 'end'): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }
}
