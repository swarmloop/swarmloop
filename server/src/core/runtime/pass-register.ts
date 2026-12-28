import { inOperation } from './operation';
import { outsideHaltScope } from './halt-scope';

/** A background pass: its name and the work of one run of it, which resolves when everything the pass started has ended. */
interface Pass {
  name: string;
  run: () => Promise<unknown>;
}

export interface RegisteredPass {
  /** Runs the pass inside a pass operation. It settles quietly: a failure stays with the owner's own handling. */
  run(): Promise<void>;
  /** Removes this registration, and only this one. */
  forget(): void;
}

/** Where each pass owner registers its pass, so every pass runs inside an operation and the passes can be listed. */
class PassRegister {
  private readonly passes = new Map<string, Pass>();

  private async runOf(pass: Pass): Promise<void> {
    try {
      // A pass belongs to no step: it runs outside the halt of the step that woke it.
      await outsideHaltScope(() => inOperation({ kind: 'pass', name: pass.name }, () => pass.run()));
    } catch {
      // The owner of the pass records and logs its own failure.
    }
  }

  /** Keeps `pass` by its name; a later registration of the name replaces the earlier one. */
  register(pass: Pass): RegisteredPass {
    this.passes.set(pass.name, pass);
    return {
      run: () => this.runOf(pass),
      forget: () => {
        if (this.passes.get(pass.name) === pass) {
          this.passes.delete(pass.name);
        }
      },
    };
  }

  /** Runs the pass named `name` once inside its pass operation, as its owner's timer does. False when no pass has the name. */
  async run(name: string): Promise<boolean> {
    const pass = this.passes.get(name);
    if (!pass) return false;
    await this.runOf(pass);
    return true;
  }

  /** The names of the registered passes, each once. */
  names(): string[] {
    return [...this.passes.keys()];
  }
}

export const passRegister = new PassRegister();
