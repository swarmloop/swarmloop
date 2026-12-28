import { SwarmloopError } from '../../core/errors/swarmloop-error';

/** Where a services failure was read: the repository, the commit and the file (the Dockerfile or the compose file). */
export interface ServiceOrigin {
  repository: string;
  commit: string;
  path: string;
}

/**
 * The project's services cannot run: the compose file cannot be read or planned, or a service does not build, start or
 * answer. `detail` is the text of the failure; `service` is the service it is about, when one is known; `origin` is
 * where it was read, which the message names on a first line before the detail.
 */
export class ServicesFailed extends SwarmloopError {
  constructor(
    readonly detail: string,
    readonly service?: string,
    readonly origin?: ServiceOrigin,
  ) {
    super(
      origin ? `repository ${origin.repository}, commit ${origin.commit}, path ${origin.path}\n${detail}` : detail,
      { category: 'environment' },
    );
    this.name = 'ServicesFailed';
  }
}

/** Runs `work` of the service `name`: a failure that is not a ServicesFailed already is that service's, which did not start. */
export async function failingAs<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof ServicesFailed
      ? new ServicesFailed(error.detail, error.service ?? name, error.origin)
      : new ServicesFailed(
          `service ${name} did not start:\n${error instanceof Error ? error.message : String(error)}`,
          name,
        );
  }
}
