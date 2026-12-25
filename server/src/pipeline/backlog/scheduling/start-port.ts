import { Injectable } from '@nestjs/common';
import type { MainAtStart } from '../../../contract/api';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';

/** What the scheduler asks for when it starts a task: a run like the one New run makes. */
export interface BacklogStart {
  /** The key of the planned run the task already is: the start goes on in that run, not in a new one. */
  key: string;
  /** The revision of the task as the pass read it: the start refuses a task a person or the planner changed since. */
  revision: number;
  /** The task's title, which names the run when it has none. */
  title: string;
  prompt: string;
  projects: string[];
  /** The person the run is started for. */
  owner: string;
  /** The owner key of the files the task holds; the run takes them when it starts, unless it is the run's own key. */
  from: string;
  /** The names of the files the task lists; only these move into the run. */
  files: string[];
  /** The state of main in each of the task's repositories, as the pass read it; the run records it. */
  mains: MainAtStart[];
}

/** `started` when the run left its wait for the backlog; `paused` when the backlog is paused or the task is not as the pass read it, and the task stays planned. */
type BacklogStartOutcome = 'started' | 'paused';

type BacklogStartFunction = (start: BacklogStart) => Promise<BacklogStartOutcome>;

/** The start of a task's run. The API layer registers the function, so the pipeline layer does not import it. */
@Injectable()
export class BacklogStartPort {
  private starter: BacklogStartFunction | null = null;

  register(starter: BacklogStartFunction): void {
    this.starter = starter;
  }

  /** Starts the planned run with this key, unless its backlog is paused. */
  start(start: BacklogStart): Promise<BacklogStartOutcome> {
    if (!this.starter) {
      return Promise.reject(new SwarmloopError('the server cannot start a backlog task here'));
    }
    return this.starter(start);
  }
}
