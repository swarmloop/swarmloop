import type { LiveHub } from '../../live/live.hub';
import type { AgentHold } from '../../sandbox/containers/container-gate';
import type { AgentRunInput, SessionSlot } from '../run/input';

/**
 * What a launch takes from the world around its process: the step's live view, an agent place, its session slot and
 * the count of the step's launches.
 */
export class LaunchScope {
  constructor(
    private readonly input: Pick<AgentRunInput, 'sessionFile' | 'withoutPlace' | 'need' | 'heldStart'>,
    private readonly hub: LiveHub | undefined,
  ) {}

  /** The live view the launch shows itself in, if any. */
  get live(): LiveHub | undefined {
    return this.hub;
  }

  /** Where the launch's chat is saved. */
  get sessionFile(): SessionSlot {
    return this.input.sessionFile;
  }

  /** What the sandbox holds the start for: the pause, the room for its need, and an agent place unless it takes none. */
  held(onPaused: () => void, agent: Pick<AgentHold, 'step' | 'onWait'>): { onPaused: () => void; agent: AgentHold } {
    const { withoutPlace, need, heldStart: start } = this.input;
    return {
      onPaused,
      agent: {
        ...agent,
        ...(withoutPlace ? { withoutPlace } : {}),
        ...(need ? { need } : {}),
        ...(start ? { start } : {}),
      },
    };
  }

  /** Counts the launch among the step's launches. */
  async countLaunch(step: string): Promise<void> {
    await this.input.sessionFile.countLaunch(step);
  }
}
