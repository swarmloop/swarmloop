import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { AttachmentStore } from '../../history/files/attachment-store';
import { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { BacklogStartPort } from '../../pipeline/backlog/scheduling/start-port';
import { CommandService } from '../../pipeline/commands/command.service';
import { RunCommandsService } from '../run-commands/run-commands.service';

/** Starts a backlog task as `POST /runs` starts a run: the same plan, the same command, the owner as the person. */
@Injectable()
export class BacklogStart implements OnModuleInit {
  constructor(
    private readonly port: BacklogStartPort,
    private readonly runs: RunCommandsService,
    private readonly commands: CommandService,
    private readonly settings: UserSettingRepository,
    private readonly files: AttachmentStore,
  ) {}

  onModuleInit(): void {
    this.port.register(async ({ key, prompt, projects, owner, from, files }) => {
      const agents = (await this.settings.read(owner))?.agents ?? null;
      const plan = await this.runs.plan({ key, prompt, projects }, owner);
      // The run takes the files through its own attachments: the start command, the prompt and retention find them there.
      await this.files.move(from, plan.key, files);
      await this.commands.submit(
        'start',
        plan.key,
        { ...plan },
        { create: { targetPath: null, startedBy: owner, agents } },
      );
      return plan.key;
    });
  }
}
