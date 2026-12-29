import type { AgentRunInput } from '../agent/run/runner';
import type { ContainerGate } from '../sandbox/containers/container-gate';
import type { FakeAgentRunner } from './test-app';

/** The answer of a launch that died: no text and exit code 1, as the step reads a launch that failed. */
const DIED = {
  responseText: '',
  chatId: null,
  tokensIn: 0,
  tokensOut: 0,
  usd: 0,
  killReason: null,
  exitCode: 1,
  resumed: false,
};

/**
 * The agent process of a test app, as `SandboxService.spawn` gates it: every launch of a step takes a place in the
 * real `ContainerGate`, stays open until the spec lets it end, and gives the place back. A launch of a scripted step
 * names no run and is not an agent container. The peak is the most that ever ran at once; `waited` is every wait the
 * gate told. A launch answers nothing, so the real step reads its answer from the app's blocks, unless it dies: `failing`
 * names a step whose first `times` launches die when the spec ends them, after they held their place, and answer a
 * failed launch (`Infinity` for every launch).
 */
export class GatedAgents implements FakeAgentRunner {
  peak = 0;
  readonly steps: string[] = [];
  readonly waited: string[] = [];
  private gate: ContainerGate | undefined;
  private holding = true;
  private running = 0;
  private readonly ends: (() => void)[] = [];
  private readonly opening: (() => void)[] = [];

  constructor(private failing: { step: string; times: number } | null = null) {}

  /** The gate the app admits its containers through: `app.app.get(ContainerGate)`. */
  through(gate: ContainerGate): void {
    this.gate = gate;
  }

  get open(): number {
    return this.running;
  }

  /** Resolves when an agent is open, at once when one is: the spec waits for the launch it expects, not for a clock. */
  untilOpen(): Promise<void> {
    if (this.running > 0) return Promise.resolve();
    return new Promise<void>((open) => this.opening.push(open));
  }

  async run(step: string, input: AgentRunInput): Promise<unknown> {
    this.steps.push(step);
    const runKey = (input as Partial<AgentRunInput>).runKey;
    if (!this.gate || !runKey) return undefined;
    const dies = this.dies(step);
    // As AgentLaunch tells its owner: when the start waits, and once more when the spawn is over.
    const told: Promise<void>[] = [];
    const tell = (): void => {
      told.push(input.onStartWait?.() ?? Promise.resolve());
    };
    const release = await this.gate.admit(tell, runKey, {
      step: input.liveStep ?? input.step,
      withoutPlace: input.withoutPlace,
      onWait: (text) => {
        this.waited.push(text);
        tell();
      },
    });
    tell();
    await Promise.all(told);
    this.running += 1;
    this.peak = Math.max(this.peak, this.running);
    for (const open of this.opening.splice(0)) open();
    if (this.holding) await new Promise<void>((end) => this.ends.push(end));
    this.running -= 1;
    release();
    return dies ? DIED : undefined;
  }

  /** Whether this launch of `step` is one of the failing ones, which uses up one of them. */
  private dies(step: string): boolean {
    if (this.failing?.step !== step || this.failing.times <= 0) return false;
    this.failing.times -= 1;
    return true;
  }

  /** Lets the agent that has run the longest end. False when none runs. */
  endOldest(): boolean {
    const end = this.ends.shift();
    end?.();
    return end !== undefined;
  }

  /** Every open agent ends, and later launches end as soon as they run. */
  endAll(): void {
    this.holding = false;
    while (this.endOldest());
  }
}
