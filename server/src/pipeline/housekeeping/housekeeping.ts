import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { markedInterval } from '../../core/output/entered-marks';
import { Clock } from '../../core/clock';
import { backgroundWork } from '../../core/runtime/background-work';
import { passRegister, type RegisteredPass } from '../../core/runtime/pass-register';
import { git, originUrl } from '../../git/git';
import { RuntimeModelRefresh } from '../../agent/models/runtime-model-refresh';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { RetentionSetting } from '../../history/accounts/retention-setting';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import { AttachmentStore } from '../../history/files/attachment-store';
import { root } from '../../history/files/run-paths';
import { listGitProjects, resolveCheckoutPath, resolveCheckoutsRoot } from '../../config/agents/checkout-path';
import { CheckoutService } from '../../steps/shared/git-work/checkout.service';
import { DiskGuard } from './disk-guard';
import { RunRetention } from './run-retention';

const DAY_MS = 86_400_000;
const CATCH_UP_MARKER = 'retention-catch-up';

/** What the API process does on its own: at startup, and once a day. */
@Injectable()
export class Housekeeping implements OnModuleDestroy {
  private readonly logger = new Logger(Housekeeping.name);
  private timer: NodeJS.Timeout | null = null;
  private freeTimer: NodeJS.Timeout | null = null;
  /** The remote list refreshes that were started and not yet ended, one after another. */
  private remoteRefresh: Promise<void> = Promise.resolve();
  private readonly work = backgroundWork.owner('Housekeeping');
  private freeing = false;
  private readonly prunePass: RegisteredPass;
  private readonly freePass: RegisteredPass;

  constructor(
    private readonly config: AppConfig,
    private readonly checkouts: CheckoutService,
    private readonly retention: RunRetention,
    private readonly disk: DiskGuard,
    private readonly clock: Clock,
    private readonly uploads: AttachmentStore,
    private readonly runtimeModels: RuntimeModelRefresh,
    private readonly remotes: RemoteRepositories,
    private readonly checkoutRows: CheckoutRepository,
    private readonly retentionSetting: RetentionSetting,
  ) {
    this.prunePass = passRegister.register({ name: 'housekeeping prune', run: () => this.prune() });
    this.freePass = passRegister.register({ name: 'housekeeping free runs', run: () => this.freeSettledPass() });
  }

  /**
   * Before the server serves requests: refreshes the runtime rows that are due, then stores the origin of each checkout
   * folder that has none yet. A failure is logged and never stops the start.
   */
  async prepare(): Promise<void> {
    await this.attempt('runtime models were not refreshed', () => this.runtimeModels.refreshDue());
    await this.attempt('checkout origins were not filled', () => this.fillOrigins());
  }

  /** Runs one piece of work; a failure is logged and the next piece goes on. */
  private async attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.warn(`${what}: ${String(error)}`);
    }
  }

  /** Reads the origin of each folder with no stored origin once, and stores it, with '' for a folder with no remote. */
  private async fillOrigins(): Promise<void> {
    const base = root(this.config);
    const { CHECKOUTS_ROOT, SWARMLOOP_REPOS } = this.config.env;
    for (const name of listGitProjects(base, CHECKOUTS_ROOT, SWARMLOOP_REPOS)) {
      if ((await this.checkoutRows.originOf(name)) !== null) {
        continue;
      }
      const path = resolveCheckoutPath(base, CHECKOUTS_ROOT, name, '');
      await this.attempt(`origin of ${name} was not read`, async () => {
        await this.checkoutRows.saveCheckout(name, '', (await originUrl(path, name, 'origin is unreadable')) ?? '');
      });
    }
  }

  /**
   * Prunes the registrations whose worktree is gone in this container, locks the live ones, and applies retention when
   * the last time it ran, which the marker holds, is a day ago or more, or is not known: the first start, and a server
   * that restarts more often than once a day still cleans.
   */
  async startup(): Promise<void> {
    await this.sweepUploads();
    this.logCheckouts();
    try {
      await this.tidyRegistrations();
    } catch (error) {
      this.logger.warn(`worktree registrations were not tidied: ${String(error)}`);
    }
    await this.packCheckouts();
    void this.refreshRemotes();
    if (this.retentionDue()) {
      await this.applyRetention();
    }
  }

  /**
   * Refreshes the due remote repository lists after the one in progress, never delaying what starts next: a host that is
   * slow to list holds no run or backlog pass. A failure is logged.
   */
  private refreshRemotes(): Promise<void> {
    this.remoteRefresh = this.work.track(
      this.remoteRefresh.then(() =>
        this.attempt('remote repository lists were not refreshed', () => this.remotes.refreshDue()),
      ),
    );
    return this.remoteRefresh;
  }

  /** True when no retention time is stored, it does not read as a time, or it is a day old or more by the clock. */
  private retentionDue(): boolean {
    const marker = join(root(this.config), 'data', CATCH_UP_MARKER);
    if (!existsSync(marker)) {
      return true;
    }
    const last = Date.parse(readFileSync(marker, 'utf8').trim());
    return Number.isNaN(last) || this.clock.now() - last >= DAY_MS;
  }

  /** Removes the files of runs that finished longer ago than the retention setting (never passes 0, which ages nothing) and stores the time. A failure is logged and the work goes on. */
  private async applyRetention(): Promise<void> {
    try {
      await this.retention.apply((await this.retentionSetting.days()) ?? 0);
      mkdirSync(join(root(this.config), 'data'), { recursive: true });
      writeFileSync(join(root(this.config), 'data', CATCH_UP_MARKER), `${this.clock.iso()}\n`);
    } catch (error) {
      this.logger.warn(`retention pass failed: ${String(error)}`);
    }
  }

  /** Says which folder the checkouts come from and which projects it offers, so a wide default shows at once. Never throws. */
  private logCheckouts(): void {
    const { CHECKOUTS_ROOT, SWARMLOOP_REPOS } = this.config.env;
    let folder: string | null = null;
    try {
      const base = root(this.config);
      folder = resolveCheckoutsRoot(base, CHECKOUTS_ROOT);
      const names = listGitProjects(base, CHECKOUTS_ROOT, SWARMLOOP_REPOS);
      this.logger.log(`checkouts in ${folder}: ${names.length > 0 ? names.join(', ') : 'none'}`);
    } catch (error) {
      this.logger.warn(
        folder
          ? `checkouts folder ${folder} is missing or unreadable: ${String(error)}`
          : `checkouts not found: ${String(error)}`,
      );
    }
  }

  /** Once a day: dangling images, old build cache, staged uploads older than a day, the files of old runs and the left /tmp folders. Every `MERGE_WATCH_MIN` minutes: the workspaces of merged, closed and skipped runs. */
  schedule(): void {
    this.stop();
    this.timer = markedInterval(
      'housekeeping prune',
      () => {
        void this.prunePass.run();
      },
      DAY_MS,
    );
    this.freeTimer = markedInterval(
      'housekeeping free runs',
      () => {
        void this.freePass.run();
      },
      this.config.env.MERGE_WATCH_MIN * 60_000,
    );
  }

  /** The daily pass: it ends when every piece of its work has, whether the piece worked or failed. */
  private prune(): Promise<unknown> {
    return Promise.allSettled([
      this.work.track(this.disk.pruneDocker()),
      this.work.track(this.sweepUploads()),
      this.work.track(this.applyRetention()),
      this.work.track(this.attempt('runtime models were not refreshed', () => this.runtimeModels.refreshDue())),
      this.refreshRemotes(),
    ]);
  }

  /** Removes the staged uploads that no message or run took within a day. */
  private async sweepUploads(): Promise<void> {
    try {
      await this.uploads.sweepStale();
    } catch (error) {
      this.logger.warn(`staged uploads were not swept: ${String(error)}`);
    }
  }

  /** The pass every few minutes: a tick that finds the last pass still running leaves it to end, so passes never pile up behind a slow one. */
  private freeSettledPass(): Promise<void> {
    if (this.freeing) return Promise.resolve();
    this.freeing = true;
    return this.work.track(this.everyFewMinutes().finally(() => (this.freeing = false)));
  }

  private async everyFewMinutes(): Promise<void> {
    await this.freeSettledRuns();
    await this.packCheckouts();
  }

  private async freeSettledRuns(): Promise<void> {
    try {
      await this.retention.freeSettled();
      await this.retention.removeEndedCommands((await this.retentionSetting.days()) ?? 0);
    } catch (error) {
      this.logger.warn(`retention pass failed: ${String(error)}`);
    }
  }

  /**
   * Packs the loose objects of each checkout with git's own maintenance, which acts only on a checkout that gathered
   * enough of them, so no read walks thousands of loose files. A checkout that fails is logged and the next goes on.
   */
  private async packCheckouts(): Promise<void> {
    const base = root(this.config);
    const { CHECKOUTS_ROOT, SWARMLOOP_REPOS } = this.config.env;
    let names: string[];
    try {
      names = listGitProjects(base, CHECKOUTS_ROOT, SWARMLOOP_REPOS);
    } catch (error) {
      this.logger.warn(`checkouts were not packed: ${String(error)}`);
      return;
    }
    for (const name of names) {
      try {
        await git([
          '-C',
          resolveCheckoutPath(base, CHECKOUTS_ROOT, name, ''),
          'maintenance',
          'run',
          '--auto',
          '--task=loose-objects',
        ]);
      } catch (error) {
        this.logger.warn(`checkout ${name} was not packed: ${String(error)}`);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stop();
    this.prunePass.forget();
    this.freePass.forget();
    await this.work.settled();
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.freeTimer) clearInterval(this.freeTimer);
    this.freeTimer = null;
  }

  private async tidyRegistrations(): Promise<void> {
    const base = root(this.config);
    const own = join(base, 'worktrees');
    for (const name of listGitProjects(base, this.config.env.CHECKOUTS_ROOT, this.config.env.SWARMLOOP_REPOS)) {
      const checkout = { name, path: resolveCheckoutPath(base, this.config.env.CHECKOUTS_ROOT, name, '') };
      const listed = await git(['-C', checkout.path, 'worktree', 'list', '--porcelain']);
      for (const block of listed.split('\n\n')) {
        const lines = block.split('\n');
        const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
        if (!path?.startsWith(`${own}/`)) {
          continue;
        }
        const locked = lines.find((line) => line === 'locked' || line.startsWith('locked '));
        if (!existsSync(path)) {
          if (locked?.includes('swarmloop run')) {
            await git(['-C', checkout.path, 'worktree', 'unlock', path]);
          }
        } else if (!locked) {
          await this.checkouts.lockWorktree(path.slice(own.length + 1).split('/')[0], checkout, path);
        }
      }
      await git(['-C', checkout.path, 'worktree', 'prune']);
    }
  }
}
