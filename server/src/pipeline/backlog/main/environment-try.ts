import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { CheckoutService } from '../../../steps/shared/git-work/checkout.service';
import { backgroundWork } from '../../../core/runtime/background-work';

/** The build of a repository's environment image at a ref of its checkout; the environment layer implements it. */
export abstract class MainImageBuild {
  abstract buildAt(repo: string, repoPath: string, ref: string): Promise<void>;
}

/**
 * How long the wait of a run on its repository's environment lets pass before it tries main's environment build again:
 * as long as a code host outage's retry, since each try fetches main and may build an image.
 */
export const MAIN_BUILD_RETRY_MS = 5 * 60_000;

/**
 * The tries to build the environment of a repository's main, as it is on the code host now. A try is a fetch and an
 * image build that can last many minutes, so it runs here, outside the pass that asked for it: the pass reads a finished
 * result, or starts a try and goes on. This class owns the tries it started and waits for them when the module closes.
 */
@Injectable()
export class MainEnvironmentTry implements OnModuleDestroy {
  private readonly logger = new Logger(MainEnvironmentTry.name);
  private readonly work = backgroundWork.owner('MainEnvironmentTry');
  private readonly running = new Map<string, Promise<void>>();
  private readonly finished = new Map<string, boolean>();

  constructor(
    private readonly checkouts: CheckoutService,
    private readonly images: MainImageBuild,
  ) {}

  /**
   * The result of the last try of the repository, once: true when main's environment built, false when it did not.
   * Null when no result is waiting: a try then runs for the repository (one at a time), and its result is read by a later pass.
   */
  attempt(repository: string, owner: string | null): boolean | null {
    const done = this.finished.get(repository);
    if (done !== undefined) {
      this.finished.delete(repository);
      return done;
    }
    if (!this.running.has(repository)) this.start(repository, owner);
    return null;
  }

  async onModuleDestroy(): Promise<void> {
    await this.work.settled();
  }

  private start(repository: string, owner: string | null): void {
    const started = this.work.track(
      this.builds(repository, owner)
        .then((built) => {
          this.finished.set(repository, built);
        })
        .finally(() => {
          this.running.delete(repository);
        }),
    );
    this.running.set(repository, started);
  }

  /** True when main's environment builds; false when the fetch or the build fails, whatever the cause (a registry, the network, the Dockerfile). */
  private async builds(repository: string, owner: string | null): Promise<boolean> {
    try {
      const { path, ref } = await this.checkouts.mainOf(repository, owner);
      await this.images.buildAt(repository, path, ref);
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.logger.warn(`the environment of ${repository} does not build on main: ${text}`);
      return false;
    }
  }
}
