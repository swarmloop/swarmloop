import { PERSON_RESUME } from '../pipeline/commands/resume-sender';
import type { ConversationView } from '../contract/backlog/plan-chat';
import type { RunBriefView } from '../contract/views/run-brief';
import { Body, Controller, Delete, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import {
  AddProjectBody,
  AnswersBody,
  CreateRunBody,
  DocumentView,
  FlowView,
  LogPage,
  ProjectsView,
  RemovedRunView,
  ReplayBody,
  ResumeBody,
  SkipTaskBody,
  RunRef,
  StepView,
  TicketKeysBody,
  TicketKeysView,
} from '../contract/api';
import { Actor } from '../auth/guard/actor.decorator';
import { input } from '../core/input/pipe';
import {
  addProjectBody,
  answersBody,
  commandBody,
  createRunBody,
  eventsQuery,
  idParam,
  keyParam,
  kindParam,
  logQuery,
  replayBody,
  resumeBody,
  runsQuery,
  skipTaskBody,
  stepPageParam,
  stepParam,
  ticketKeysBody,
  transcriptQuery,
} from './run-inputs';
import {
  parseEnded,
  parsePart,
  type RunOutcomeFilter,
  type RunsPage,
  type RunsQuery,
} from '../contract/views/run-list';
import type { CommandInput, CommandTaken } from '../contract/commands/command';
import { isTaken } from '../contract/commands/command';
import type { AgentCallTextsView } from '../contract/steps/agent-call';
import type { RawLogPage } from '../contract/readable-log/raw-page';
import type { StepEventPage } from '../contract/steps/step-events';
import { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { CommandService } from '../pipeline/commands/command.service';
import type { ReplayPayload } from './run-commands/command-handlers';
import { acceptedWhenTaken, dispatchCommand, type DispatchAnswer } from './run-commands/run-command-dispatch';
import { RunCommandsService } from './run-commands/run-commands.service';
import { RunQueriesService } from './run-queries/run-queries.service';

/** A started run and a taken command are accepted; anything else the run answers with is OK. */
export function httpStatus(result: RunRef | CommandTaken): number {
  return isTaken(result) || result.status === 'started' ? 202 : 200;
}

@Controller()
export class RunsController {
  constructor(
    private readonly queries: RunQueriesService,
    private readonly runs: RunCommandsService,
    private readonly commands: CommandService,
    private readonly settings: UserSettingRepository,
  ) {}

  @Get('runs')
  list(
    @Query(input(runsQuery)) { part, q, cursor, backlog, outcome, ended, parent }: Record<string, string | undefined>,
  ): Promise<RunsPage> {
    const query: RunsQuery = { part: parsePart(part ?? null), q: q ?? '', cursor };
    if (backlog) query.backlog = backlog;
    if (parent) query.parent = parent;
    if (outcome) query.outcome = outcome as RunOutcomeFilter;
    if (ended) query.ended = parseEnded(ended) ?? undefined;
    return this.queries.list(query);
  }

  @Get('runs/:key/events')
  events(
    @Param('key', input(keyParam)) key: string,
    @Query(input(eventsQuery)) query: { step?: string; after?: string; limit?: string },
  ): Promise<StepEventPage> {
    return this.queries.stepEventPage(key, query);
  }

  @Get('runs/:key/steps/:step/log')
  stepLog(
    @Param('key', input(keyParam)) key: string,
    @Param('step', input(stepParam)) step: string,
    @Query(input(logQuery)) { attempt, before, size, command, messages }: Record<string, string | undefined>,
  ): Promise<LogPage> {
    return this.queries.stepLog(key, step, attempt || null, { before, size, command, messages });
  }

  @Get('runs/:key/steps/:step/transcript')
  transcript(
    @Param('key', input(keyParam)) key: string,
    @Param('step', input(stepParam)) step: string,
    @Query(input(transcriptQuery)) { attempt, before, after, limit }: Record<string, string | undefined>,
  ): Promise<RawLogPage> {
    return this.queries.rawLog(key, step, attempt || null, { before, after, limit });
  }

  @Get('runs/:key/calls/:id/texts')
  callTexts(
    @Param('key', input(keyParam)) key: string,
    @Param('id', input(idParam)) id: number,
  ): Promise<AgentCallTextsView> {
    return this.queries.callTexts(key, id);
  }

  @Get('runs/:key/steps/:step')
  step(
    @Param('key', input(keyParam)) key: string,
    @Param('step', input(stepPageParam)) step: string,
  ): Promise<StepView> {
    return this.queries.step(key, step);
  }

  @Get('runs/:key/conversation')
  conversation(@Param('key', input(keyParam)) key: string): Promise<ConversationView> {
    return this.queries.conversation(key);
  }

  @Get('runs/:key/brief')
  brief(@Param('key', input(keyParam)) key: string): Promise<RunBriefView> {
    return this.queries.brief(key);
  }

  @Get('runs/:key/documents/:kind')
  document(
    @Param('key', input(keyParam)) key: string,
    @Param('kind', input(kindParam)) kind: string,
  ): Promise<DocumentView> {
    return this.queries.document(key, kind);
  }

  @Get('runs/:key')
  flow(@Param('key', input(keyParam)) key: string): Promise<FlowView> {
    return this.queries.flow(key);
  }

  @Post('runs/ticket-keys')
  ticketKeys(
    @Body(input(ticketKeysBody)) body: TicketKeysBody,
    @Actor() actor: string | null,
  ): Promise<TicketKeysView> {
    return this.runs.ticketKeys(body, actor);
  }

  @Post('runs')
  async create(
    @Body(input(createRunBody)) body: CreateRunBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Actor() actor: string | null,
  ): Promise<DispatchAnswer<RunRef>> {
    const settings = actor ? await this.settings.read(actor) : null;
    const plan = await this.runs.plan(body, actor);
    const result = await dispatchCommand<RunRef>(
      this.commands,
      'start',
      plan.key,
      { ...plan, attachments: body.attachments },
      undefined,
      {
        create: { targetPath: null, startedBy: actor, agents: settings?.agents ?? null },
        expectedRevision: body.expectedRevision,
        actor,
      },
    );
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/answers')
  async answers(
    @Param('key', input(keyParam)) key: string,
    @Body(input(answersBody)) body: AnswersBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<FlowView>> {
    const result = await dispatchCommand<FlowView>(
      this.commands,
      'answer',
      key,
      { answers: body.answers, source: 'person' },
      idempotencyKey,
      { expectedRevision: body.expectedRevision, actor },
    );
    acceptedWhenTaken(response, result);
    return result;
  }

  @Post('runs/:key/steps/:step/replay')
  async replay(
    @Param('key', input(keyParam)) key: string,
    @Param('step', input(stepParam)) step: string,
    @Body(input(replayBody)) body: ReplayBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<RunRef>> {
    const payload: ReplayPayload = {
      step,
      prompt: body.prompt ?? '',
      phases: body.phases,
      attachments: body.attachments,
    };
    const result = await dispatchCommand<RunRef>(this.commands, 'replay', key, payload, idempotencyKey, {
      expectedRevision: body.expectedRevision,
      actor,
    });
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/stop')
  async stop(
    @Param('key', input(keyParam)) key: string,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Actor() actor: string | null,
    @Body(input(commandBody)) body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<DispatchAnswer<RunRef>> {
    const result = await dispatchCommand<RunRef>(this.commands, 'stop', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
      actor,
    });
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/skip-task')
  async skipTask(
    @Param('key', input(keyParam)) key: string,
    @Body(input(skipTaskBody)) body: SkipTaskBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<RunRef>> {
    const result = await dispatchCommand<RunRef>(this.commands, 'skip', key, { taskId: body.taskId }, idempotencyKey, {
      expectedRevision: body.expectedRevision,
      actor,
    });
    acceptedWhenTaken(response, result);
    return result;
  }

  @Delete('runs/:key')
  async remove(
    @Param('key', input(keyParam)) key: string,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Body(input(commandBody)) body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<RemovedRunView>> {
    const result = await dispatchCommand<RemovedRunView>(this.commands, 'remove', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
      actor,
    });
    acceptedWhenTaken(response, result);
    return result;
  }

  @Post('runs/:key/rebase')
  async rebase(
    @Param('key', input(keyParam)) key: string,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Body(input(commandBody)) body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<RunRef>> {
    const result = await dispatchCommand<RunRef>(this.commands, 'rebase', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
      actor,
    });
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/projects')
  async addProject(
    @Param('key', input(keyParam)) key: string,
    @Body(input(addProjectBody)) body: AddProjectBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<ProjectsView>> {
    const result = await dispatchCommand<ProjectsView>(
      this.commands,
      'projects',
      key,
      { name: body.name ?? '' },
      idempotencyKey,
      { expectedRevision: body.expectedRevision, actor },
    );
    acceptedWhenTaken(response, result);
    return result;
  }

  @Post('runs/:key/resume')
  async resume(
    @Param('key', input(keyParam)) key: string,
    @Body(input(resumeBody)) body: ResumeBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<DispatchAnswer<RunRef>> {
    const result = await dispatchCommand<RunRef>(
      this.commands,
      'resume',
      key,
      { prompt: body?.prompt, ...PERSON_RESUME },
      idempotencyKey,
      {
        expectedRevision: body?.expectedRevision,
        actor,
      },
    );
    response.status(httpStatus(result));
    return result;
  }
}
