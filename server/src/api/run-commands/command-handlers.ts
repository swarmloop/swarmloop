import { Injectable, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { AddProjectBody, AnswerSource, CreateRepositoryBody } from '../../contract/api';
import { CommandService } from '../../pipeline/commands/command.service';
import { Reconciler } from '../../pipeline/reconciler/reconciler';
import { startByOf } from '../../pipeline/commands/resume-sender';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { PipelineService } from '../../pipeline/pipeline.service';
import { CommandRepository } from '../../history/commands/command.repository';
import { RunAnswersService } from './run-answers.service';
import { RunCommandsService, StartPlan } from './run-commands.service';
import { RunSubtaskCommandsService } from './run-subtask-commands.service';
import { RunRebaseService } from './run-rebase.service';
import { AttachmentStore } from '../../history/files/attachment-store';
import type { SubtaskStart } from '../../steps/shared/subtasks/subtask-ops';
import { RemoteRepositories } from '../../steps/prepare/remote-repositories.service';
import type { CodeHostName } from '../../integrations/code-host/code-host.registry';
import { PlanChatService } from '../backlogs/plan-chat.service';

export interface ReplayPayload {
  step: string;
  prompt: string;
  phases?: string[];
  /** Who asks: a planner with its level, or the person's mark. No `by` is the person's replay. */
  by?: string;
  level?: number;
  /** Ids of the uploaded files the run takes. */
  attachments?: string[];
}

/** A replay with no `by` stays the person's, so it passes no starter. */
function replayStarter(payload: ReplayPayload): SubtaskStart | undefined {
  if (payload.by === 'planner' && typeof payload.level === 'number') return { by: 'planner', level: payload.level };
  return payload.by === 'person' ? { by: 'person', level: null } : undefined;
}

/** Maps each command type to the service that did the work before the command path. */
@Injectable()
export class CommandHandlers implements OnModuleInit, OnApplicationBootstrap {
  constructor(
    private readonly executor: CommandService,
    private readonly reconciler: Reconciler,
    private readonly runs: RunCommandsService,
    private readonly answering: RunAnswersService,
    private readonly taskCommands: RunSubtaskCommandsService,
    private readonly rebases: RunRebaseService,
    private readonly subtasks: SubtaskPort,
    private readonly pipeline: PipelineService,
    private readonly commandRepository: CommandRepository,
    private readonly planChat: PlanChatService,
    private readonly files: AttachmentStore,
    private readonly remote: RemoteRepositories,
  ) {}

  onModuleInit(): void {
    this.subtasks.register({
      open: (parent, task) => this.taskCommands.openSubtask(parent, task),
      launch: (parent, task) => this.taskCommands.launchSubtask(parent, task),
      interrupt: (key) => this.pipeline.interrupt(key, { command: 'skip' }),
      supersede: (runId) => this.commandRepository.supersede(runId),
    });
    const on = this.executor.register.bind(this.executor);
    on('start', async (key, payload) => {
      await this.files.claim(key, payload.attachments as string[] | undefined);
      return this.runs.startPlanned(payload as unknown as StartPlan);
    });
    on('resume', (key, payload) =>
      this.runs.resume(key, payload.prompt as string | undefined, startByOf({ payload: JSON.stringify(payload) })),
    );
    on('answer', async (key, payload, context) => {
      if (typeof payload.message !== 'string') {
        return this.answering.answers(
          key,
          payload,
          payload.source as AnswerSource,
          payload.waitsForMain as string | undefined,
        );
      }
      const answered = await this.answering.fromMessage(
        key,
        payload.message,
        payload.source as AnswerSource,
        payload.waitsForMain as string | undefined,
      );
      // A person's message is kept in the conversation once it is answered; a planner's answer is not a message of the person.
      if (payload.source === 'person') await this.planChat.recordAnswer(key, payload, context.commandId);
      return answered;
    });
    on('plan-chat', (key, payload, context) => this.planChat.record(key, payload, context.commandId));
    on('replay', async (key, payload, context) => {
      const replay = payload as unknown as ReplayPayload;
      await this.files.claim(key, replay.attachments);
      return this.runs.replay(key, replay.step, replay.prompt, replay.phases, replayStarter(replay), context.commandId);
    });
    on('stop', (key, _payload, context) => this.runs.stop(key, context.actor ?? undefined));
    on('remove', (key, payload) => this.runs.remove(key, payload.keepRequests === true));
    on('skip', (key, payload, context) =>
      this.taskCommands.skipTask(key, (payload.taskId as string | undefined) ?? '', context.commandId),
    );
    on('projects', (key, payload) => this.runs.addProject(key, (payload as AddProjectBody).name ?? ''));
    on('create-repository', (_key, payload, context) =>
      this.remote.create(payload as unknown as CreateRepositoryBody, context.actor),
    );
    on('remote-refresh', (_key, payload, context) => this.remote.refresh(context.actor, payload.host as CodeHostName));
    on('rebase', (key, payload) =>
      typeof payload.main === 'string'
        ? this.rebases.rebase(key, false, payload.main)
        : this.rebases.rebase(
            key,
            payload.byParent === true,
            undefined,
            payload.keepsWait === true,
            typeof payload.hostConflict === 'string' ? payload.hostConflict : null,
            typeof payload.note === 'string' ? payload.note : undefined,
          ),
    );
  }

  /** The commands a server that stopped left behind: the reconciler settles them, then hands back the starts nothing owns. */
  async onApplicationBootstrap(): Promise<void> {
    await this.reconciler.reconcileCommands();
    await this.reconciler.handBackUnclaimedStarts();
    await this.reconciler.resumeSubtaskParents(true);
  }
}
