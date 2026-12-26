import type { OnModuleInit } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { redact } from '../../config/env/redact';
import { Clock } from '../../core/clock';
import { MAIN_FAILED_JOB_FILE } from '../../core/files/brief-folders';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { AttachmentStore } from '../../history/files/attachment-store';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { REASON } from '../../contract/states/run-state';
import { plannedReason } from '../../history/backlog/task-rows';
import { ownerColumns, writeRunState } from '../../history/run-state';
import { TuningLogs } from '../../pipeline/backlog/checks-report/tuning-logs';
import { BacklogStartPort } from '../../pipeline/backlog/scheduling/start-port';
import { RepositoryHost } from '../../steps/shared/git-work/repository-host';
import { CommandService } from '../../pipeline/commands/command.service';
import { RunCommandsService } from '../run-commands/run-commands.service';

/** Starts the planned run of a backlog task as `POST /runs` starts a run: the same plan, the same command, the owner as the person. */
@Injectable()
export class BacklogStart implements OnModuleInit {
  private readonly logger = new Logger(BacklogStart.name);

  constructor(
    private readonly port: BacklogStartPort,
    private readonly runs: RunCommandsService,
    private readonly runRows: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly commands: CommandService,
    private readonly settings: UserSettingRepository,
    private readonly files: AttachmentStore,
    private readonly clock: Clock,
    private readonly host: RepositoryHost,
    private readonly tuningLogs: TuningLogs,
  ) {}

  onModuleInit(): void {
    this.port.register(async ({ key, revision, title, prompt, projects, owner, from, files, mains }) => {
      const agents = (await this.settings.read(owner))?.agents ?? null;
      // The row exists, so the start command does not ask for the owner's credentials: a missing one keeps the task
      // planned, and the next pass tries again.
      await this.commands.assertCredentials({ targetPath: null, startedBy: owner, agents });
      const plan = await this.runs.plan({ key, prompt, projects }, owner, true);
      // The run is the task's own row: the owner and the agents are the person's at this start, a run with a title
      // keeps it, and the run leaves its wait for the backlog now, so no later pass starts it a second time. A paused
      // backlog, a skipped or merged task and a task changed since the pass read it refuse the claim, and the task stays
      // planned with its files where they are.
      // The brief files hear the claim through the backlog, as they hear a task write: a started task has none.
      const claimed = await this.backlogs.noting(key, () =>
        this.runRows.changeUnlessBacklogPaused(
          key,
          (run) => {
            // The run's time starts here, as a run's does: the days the task waited as planned are no run time.
            run.createdAt = this.clock.iso();
            Object.assign(run, ownerColumns(owner, agents, run.createdAt));
            run.title ||= title;
            run.mainAtStart = mains;
            // Queued for its turn from the claim until its first step is claimed: the run holds its place in between.
            writeRunState(run, { status: 'waiting', reason: { code: REASON.queued, message: 'queued for its turn' } });
          },
          revision,
        ),
      );
      if (!claimed) return 'paused';
      try {
        // The run takes copies of the files into its own attachments, where the start command and the prompt find them;
        // the task keeps its own, for as long as the task lives.
        if (from !== key) await this.files.copyPresent(from, key, files);
        // A run that fixes main reads the whole log of main's failed job as a file of its own, where the task's files are.
        if (claimed.fixesMain !== null) await this.writeMainFailedJob(key, claimed.fixesMain, owner);
        // A run that tunes the checks reads the CI job that ends last and the check that costs most as files of its own.
        if (claimed.tunesChecks !== null && claimed.backlogId !== null) {
          await this.tuningLogs.write(key, claimed.backlogId, claimed.tunesChecks, owner);
        }
        await this.commands.submit(
          'start',
          key,
          { ...plan },
          { create: { targetPath: null, startedBy: owner, agents } },
        );
      } catch (error) {
        // The start did not arrive: the run waits for the backlog again, and the next pass tries it.
        await this.backlogs.noting(key, () =>
          this.runRows.change(key, (run) => writeRunState(run, { status: 'waiting', reason: plannedReason('') })),
        );
        throw error;
      }
      return 'started';
    });
  }

  /**
   * The run that fixes main reads the whole log of main's failed job under /work/brief/attachments; a main with no failed job gives no file.
   * A read of the code host that fails gives no file either and never holds the start: the fix is what every other task waits for.
   */
  private async writeMainFailedJob(key: string, repository: string, owner: string): Promise<void> {
    const job = await this.host.failedMainJob(repository, owner).catch((error: unknown) => {
      this.logger.warn(
        `${key} starts without the log of main's failed job: ${error instanceof Error ? error.message : 'the read failed'}`,
      );
      return null;
    });
    if (job) await this.files.write(key, MAIN_FAILED_JOB_FILE, redact(job.trace));
  }
}
