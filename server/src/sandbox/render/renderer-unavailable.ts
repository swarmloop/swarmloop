import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { rendererWords } from '../../contract/reasons/renderer-words';
import { SwarmloopError } from '../../core/errors/swarmloop-error';

/**
 * The renderer cannot be reached, or went away during a call. It is an outage of the container layer, so it ends in the
 * docker wait; the wait keeps these words, and its next try asks the renderer.
 */
export class RendererUnavailable extends SwarmloopError {
  constructor(readonly detail: string) {
    super(rendererWords(detail), { code: ERROR_CODES.DOCKER_UNAVAILABLE, category: 'environment' });
    this.name = 'RendererUnavailable';
  }
}
