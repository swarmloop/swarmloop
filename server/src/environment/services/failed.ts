import { SwarmloopError } from '../../core/errors/swarmloop-error';

/** The project's services cannot run: the compose file cannot be read or planned, or a service does not build, start or answer. */
export class ServicesFailed extends SwarmloopError {
  constructor(message: string) {
    super(message, { category: 'environment' });
    this.name = 'ServicesFailed';
  }
}

/** Runs `work` of the service `name`: a failure that is not a ServicesFailed already is that service's, which did not start. */
export async function failingAs<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof ServicesFailed
      ? error
      : new ServicesFailed(`service ${name} did not start:\n${error instanceof Error ? error.message : String(error)}`);
  }
}
