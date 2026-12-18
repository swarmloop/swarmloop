import { Injectable, Logger } from '@nestjs/common';
import { access, mkdir, readdir, rename, rm } from 'fs/promises';
import { dirname, join } from 'path';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { SAFE_KEY, runStateFolder } from '../../core/files/run-folder';
import { ServerSettingRepository } from '../accounts/server-setting.repository';
import { BacklogRepository } from '../backlog/backlog.repository';
import { backlogMessageKey } from '../backlog/message-key';
import { taskFilesKey } from '../backlog/task-files-key';
import { isPlannedRun } from '../backlog/task-rows';
import type { RunEntity } from '../entities';
import { AttachmentStore } from '../files/attachment-store';
import { attachmentsDir, imagesDir, root } from '../files/run-paths';
import { RunRepository } from '../runs/run.repository';

/** The server setting that says the move has ended. */
const DONE_KEY = 'attachmentsMove';

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/**
 * The one-time move of an installation from before a run's files had a place beside its agent state. Every attachments
 * and images folder that is still in an agent state goes to its new place, and a backlog task whose files are still
 * held under its run's key gets an owner of its own with a copy of them. The keys come from the database. Each step is
 * safe to run again, and the marker is set only when nothing failed.
 */
@Injectable()
export class AttachmentsMove {
  private readonly logger = new Logger(AttachmentsMove.name);

  constructor(
    private readonly settings: ServerSettingRepository,
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly files: AttachmentStore,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /** Does the move, unless it has ended on an earlier start. */
  async run(): Promise<void> {
    if ((await this.settings.get(DONE_KEY)) !== null) {
      return;
    }
    const runs = await this.runs.listRuns();
    const keys = await this.keys(runs);
    let failed = 0;
    for (const key of keys) {
      failed += await this.moveFolders(key);
    }
    for (const run of runs.filter((row) => row.backlogId !== null)) {
      failed += await this.giveOwner(run);
    }
    if (failed === 0) {
      await this.settings.set(DONE_KEY, this.clock.iso());
      this.logger.log(`attachments move: ${keys.length} keys read`);
    } else {
      this.logger.warn(`attachments move: ${failed} steps failed; the move runs again at the next start`);
    }
  }

  /** The keys that can hold files: every run, every task owner and the chat of every backlog. */
  private async keys(runs: readonly RunEntity[]): Promise<string[]> {
    const keys = new Set<string>();
    for (const run of runs) {
      keys.add(run.key);
      if (run.attachmentsOwner !== null) keys.add(run.attachmentsOwner);
    }
    for (const backlog of await this.backlogs.listBacklogs()) {
      keys.add(backlogMessageKey(backlog.id as number));
    }
    return [...keys].filter((key) => SAFE_KEY.test(key));
  }

  /** Moves the attachments and images folders of one key out of its agent state. Gives how many moves failed. */
  private async moveFolders(key: string): Promise<number> {
    const state = runStateFolder(root(this.config), key);
    let failed = 0;
    for (const [folder, target] of [
      ['attachments', attachmentsDir(this.config, key)],
      ['images', imagesDir(this.config, key)],
    ]) {
      try {
        await this.moveFolder(join(state, folder), target);
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `${join(state, folder)} was not moved: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return failed;
  }

  /** Renames the folder, or, when the target has one already, the entries it lacks; then the source goes. */
  private async moveFolder(source: string, target: string): Promise<void> {
    if (!(await exists(source))) {
      return;
    }
    if (!(await exists(target))) {
      await mkdir(dirname(target), { recursive: true });
      await rename(source, target);
      return;
    }
    for (const entry of await readdir(source)) {
      if (!(await exists(join(target, entry)))) {
        await rename(join(source, entry), join(target, entry));
      }
    }
    await rm(source, { recursive: true, force: true });
  }

  /**
   * Gives a task whose files are held under its run's key an owner of its own, with a copy of them. The copy
   * comes first, so a crash leaves an unused copy and never an owner without files. A task that has not started gets
   * an owner even with no file, since files it takes later are held under its owner; a started task with no file stays
   * as it is, because it takes no more. Gives how many steps failed.
   */
  private async giveOwner(run: RunEntity): Promise<number> {
    if (run.attachmentsOwner !== null && run.attachmentsOwner !== run.key) {
      return 0;
    }
    try {
      const planned = isPlannedRun(run);
      const names = this.files.names(run.key);
      if (names.length === 0 && !planned) {
        return 0;
      }
      const owner = taskFilesKey(run.backlogId as number);
      await this.files.copyPresent(run.key, owner, names);
      await this.runs.change(run.key, (row) => {
        row.attachmentsOwner = owner;
      });
      // A task that has not started keeps its files under its owner alone, so a file a person removes from it later
      // is not in the run when it starts.
      if (planned) {
        await this.files.drop(run.key, names);
      }
      return 0;
    } catch (error) {
      this.logger.warn(
        `the files of ${run.key} got no owner: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }
}
