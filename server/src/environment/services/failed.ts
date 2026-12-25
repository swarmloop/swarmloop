import { SwarmloopError } from '../../core/errors/swarmloop-error';

/** The project's services cannot run: the compose file cannot be read or planned, or a service does not build, start or answer. */
export class ServicesFailed extends SwarmloopError {
  constructor(message: string) {
    super(message, { category: 'environment' });
    this.name = 'ServicesFailed';
  }
}
