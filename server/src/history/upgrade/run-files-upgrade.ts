import { Injectable, Logger } from '@nestjs/common';
import { access, mkdir, rename, rm } from 'fs/promises';
import { dirname } from 'path';
import { AppConfig } from '../../config/env/env';
import { Clock } from '../../core/clock';
import { runLogsFolder, runStateFolder } from '../../core/files/run-folder';
import { runLogFile } from '../../core/output/run-logs';
import { RetentionSetting } from '../accounts/retention-setting';
import { ServerSettingRepository } from '../accounts/server-setting.repository';
import { root } from '../files/run-paths';
import { LegacyFiles, pastRetention, type LegacyFile } from './legacy-files';
import { OutputImport } from './output-import';
import { StateImport } from './state-import';

/** The server setting that says the pass has ended. */
const DONE_KEY = 'runFilesUpgrade';
/** How many files are removed at once. */
const BATCH = 64;

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/**
 * The one-time move of an installation from before a run's files had a folder of their own. It reads sessions and
 * launch counts into the database, parses the agent outputs of runs within retention into events, moves logs and
 * agent homes into each run's folder, and removes what is stored or no longer kept. Each step is safe to run again, so
 * a crash at any point loses nothing: the marker is set last.
 */
@Injectable()
export class RunFilesUpgrade {
  private readonly logger = new Logger(RunFilesUpgrade.name);

  constructor(
    private readonly settings: ServerSettingRepository,
    private readonly retention: RetentionSetting,
    private readonly legacy: LegacyFiles,
    private readonly state: StateImport,
    private readonly outputs: OutputImport,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  /** Does the pass, unless it has ended on an earlier start. The retention days are read first, which also stores an environment value once. */
  async run(): Promise<void> {
    if ((await this.settings.get(DONE_KEY)) !== null) {
      return;
    }
    const days = await this.retention.days();
    const now = this.clock.now();
    const files = await this.legacy.list();
    const stored = new Set(
      [...(await this.state.run(files)), ...(await this.outputs.run(files, days, now))].map((file) => file.path),
    );
    const moved = await this.move(files.filter((file) => !pastRetention(file.run, days, now) && !file.orphan));
    const removed = files.filter((file) => !moved.has(file.path) && this.removable(file, stored, days, now));
    const failed = await this.remove(removed.map((file) => file.path));
    if (failed === 0) {
      await this.settings.set(DONE_KEY, this.clock.iso());
      this.logger.log(`run files upgrade: ${files.length} files read, ${removed.length} removed`);
    } else {
      this.logger.warn(`run files upgrade: ${failed} files were not removed; the pass runs again at the next start`);
    }
  }

  /** Whether a file goes: its content is stored, or its run is past retention or has no row, or it is a leftover nothing reads. */
  private removable(file: LegacyFile, stored: ReadonlySet<string>, days: number | null, now: number): boolean {
    const gone = file.orphan || pastRetention(file.run, days, now);
    if (file.kind === 'placeholder' || file.kind === 'planner-transcript') {
      return true;
    }
    if (file.kind === 'session' || file.kind === 'launches') {
      return gone || stored.has(file.path);
    }
    if (file.kind === 'output') {
      return gone || stored.has(file.path) || file.run === null;
    }
    return gone;
  }

  /** Renames the logs, agent homes, shell step outputs and flat check logs of these files into their run's folder. Gives the paths it moved. */
  private async move(files: readonly LegacyFile[]): Promise<Set<string>> {
    const moved = new Set<string>();
    // A folder goes first: a file moved into the run's logs would otherwise make the folder's target exist.
    const folders = (file: LegacyFile) => (file.kind === 'logs-folder' || file.kind === 'state-folder' ? 0 : 1);
    for (const file of [...files].sort((a, b) => folders(a) - folders(b))) {
      const target = this.target(file);
      if (target !== null && (await this.rename(file.path, target))) {
        moved.add(file.path);
      }
    }
    return moved;
  }

  /** Where a file moves to in its run's folder; null for a file that does not move. */
  private target(file: LegacyFile): string | null {
    const base = root(this.config);
    try {
      if (file.kind === 'logs-folder') {
        return runLogsFolder(base, file.key);
      }
      if (file.kind === 'state-folder') {
        return runStateFolder(base, file.key);
      }
      if (file.kind === 'shell-output') {
        return runLogFile(base, file.key, `${file.step}-output`);
      }
      return file.kind === 'check-log' ? runLogFile(base, file.key, file.step) : null;
    } catch {
      this.logger.warn(`${file.path} has no run folder to move to; it stays where it is`);
      return null;
    }
  }

  private async rename(from: string, to: string): Promise<boolean> {
    try {
      if (await exists(to)) {
        this.logger.warn(`${from} stays: ${to} exists already`);
        return false;
      }
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
      return true;
    } catch (error) {
      this.logger.warn(`${from} was not moved: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Removes the paths, a batch at a time. Gives how many could not be removed. */
  private async remove(paths: readonly string[]): Promise<number> {
    let failed = 0;
    for (let at = 0; at < paths.length; at += BATCH) {
      const results = await Promise.allSettled(
        paths.slice(at, at + BATCH).map((path) => rm(path, { recursive: true, force: true })),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          failed += 1;
          this.logger.warn(`a legacy file was not removed: ${String(result.reason)}`);
        }
      }
    }
    return failed;
  }
}
