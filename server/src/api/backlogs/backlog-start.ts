import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { Clock } from '../../core/clock';
import { BacklogRepository } from '../../history/backlog/backlog.repository';
import { AttachmentStore } from '../../history/files/attachment-store';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { RunRepository } from '../../history/runs/run.repository';
import { plannedReason } from '../../history/backlog/task-rows';
import { ownerColumns, writeRunState } from '../../history/run-state';
import { BacklogStartPort } from '../../pipeline/backlog/scheduling/start-port';
import { CommandService } from '../../pipeline/commands/command.service';
import { RunCommandsService } from '../run-commands/run-commands.service';

/** Starts the planned run of a backlog task as `POST /runs` starts a run: the same plan, the same command, the owner as the person. */
@Injectable()
export class BacklogStart implements OnModuleInit {
  constructor(
    private readonly port: BacklogStartPort,
    private readonly runs: RunCommandsService,
    private readonly runRows: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly commands: CommandService,
    private readonly settings: UserSettingRepository,
    private readonly files: AttachmentStore,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.port.register(async ({ key, title, prompt, projects, owner, from, files, mains }) => {
      const agents = (await this.settings.read(owner))?.agents ?? null;
      // The row exists, so the start command does not ask for the owner's credentials: a missing one keeps the task
      // planned, and the next pass tries again.
      await this.commands.assertCredentials({ targetPath: null, startedBy: owner, agents });
      const plan = await this.runs.plan({ key, prompt, projects }, owner, true);
      // The run is the task's own row: the owner and the agents are the person's at this start, a run with a title
      // keeps it, and the run leaves its wait for the backlog now, so no later pass starts it a second time. A paused
      // backlog refuses the claim, and the task stays planned with its files where they are.
      // The brief files hear the claim through the backlog, as they hear a task write: a started task has none.
      const claimed = await this.backlogs.noting(key, () =>
        this.runRows.changeUnlessBacklogPaused(key, (run) => {
          // The run's time starts here, as a run's does: the days the task waited as planned are no run time.
          run.createdAt = this.clock.iso();
          Object.assign(run, ownerColumns(owner, agents, run.createdAt));
          run.title ||= title;
          run.mainAtStart = mains;
          writeRunState(run, { status: 'waiting' });
        }),
      );
      if (!claimed) return 'paused';
      try {
        // The run takes copies of the files into its own attachments, where the start command and the prompt find them;
        // the task keeps its own, for as long as the task lives.
        if (from !== key) await this.files.copyPresent(from, key, files);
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
}
