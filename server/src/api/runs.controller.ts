import { PERSON_RESUME } from '../pipeline/commands/resume-sender';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  AddProjectBody,
  AnswersBody,
  CreateRunBody,
  FlowView,
  HistoryView,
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
import { isRunOutcomeFilter, parseEnded, parsePart, type RunsPage, type RunsQuery } from '../contract/views/run-list';
import type { CommandInput, CommandReceipt } from '../contract/commands/command';
import type { AgentCallTextsView } from '../contract/steps/agent-call';
import type { RawLogPage } from '../contract/readable-log/raw-page';
import type { StepEventPage } from '../contract/steps/step-events';
import { UserSettingRepository } from '../history/accounts/user-setting.repository';
import { CommandService } from '../pipeline/commands/command.service';
import type { ReplayPayload } from './run-commands/command-handlers';
import { dispatchCommand } from './run-commands/run-command-dispatch';
import { RunCommandsService } from './run-commands/run-commands.service';
import { RunQueriesService } from './run-queries/run-queries.service';

/** A started run is accepted; anything else the run answers with is OK. */
export function httpStatus(result: RunRef): number {
  return result.status === 'started' ? 202 : 200;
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
    @Query('part') part?: string,
    @Query('q') q?: string,
    @Query('cursor') cursor?: string,
    @Query('backlog') backlog?: string,
    @Query('outcome') outcome?: string,
    @Query('ended') ended?: string,
  ): Promise<RunsPage> {
    for (const value of [part, q, cursor, backlog, outcome, ended]) {
      if (value !== undefined && typeof value !== 'string') {
        throw new BadRequestException('part, q, cursor, backlog, outcome and ended are each given once');
      }
    }
    const query: RunsQuery = { part: parsePart(part ?? null), q: q ?? '', cursor };
    if (backlog) query.backlog = backlog;
    if (outcome) {
      if (!isRunOutcomeFilter(outcome)) {
        throw new BadRequestException('outcome is one of merged, closed, skipped or failed');
      }
      query.outcome = outcome;
    }
    if (ended) {
      const range = parseEnded(ended);
      if (!range) throw new BadRequestException('ended is two dates joined by "..", either side may be empty');
      query.ended = range;
    }
    return this.queries.list(query);
  }

  @Get('runs/:key/history')
  history(@Param('key') key: string): Promise<HistoryView> {
    return this.queries.readHistory(key);
  }

  @Get('runs/:key/events')
  events(
    @Param('key') key: string,
    @Query('step') step?: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ): Promise<StepEventPage> {
    return this.queries.stepEventPage(key, { step, after, limit });
  }

  @Get('runs/:key/steps/:step/log')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async stepLog(
    @Param('key') key: string,
    @Param('step') step: string,
    @Query('attempt') attempt?: string,
    @Query('before') before?: string,
    @Query('size') size?: string,
    @Query('command') command?: string,
    @Res({ passthrough: true }) response?: { setHeader(name: string, value: string): void },
  ): Promise<string> {
    const { text, length, from } = await this.queries.stepLog(key, step, attempt || null, { before, size, command });
    response?.setHeader('X-Log-Length', String(length));
    response?.setHeader('X-Log-From', String(from));
    return text;
  }

  @Get('runs/:key/steps/:step/transcript')
  transcript(
    @Param('key') key: string,
    @Param('step') step: string,
    @Query('attempt') attempt?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ): Promise<RawLogPage> {
    return this.queries.rawLog(key, step, attempt || null, { before, after, limit });
  }

  @Get('runs/:key/calls/:id/texts')
  callTexts(@Param('key') key: string, @Param('id', ParseIntPipe) id: number): Promise<AgentCallTextsView> {
    return this.queries.callTexts(key, id);
  }

  @Get('runs/:key/steps/:step')
  step(@Param('key') key: string, @Param('step') step: string): Promise<StepView> {
    return this.queries.step(key, step);
  }

  @Get('runs/:key')
  flow(@Param('key') key: string): Promise<FlowView> {
    return this.queries.flow(key);
  }

  @Post('runs/ticket-keys')
  ticketKeys(@Body() body: TicketKeysBody, @Actor() actor: string | null): Promise<TicketKeysView> {
    return this.runs.ticketKeys(body, actor);
  }

  @Post('runs')
  async create(
    @Body() body: CreateRunBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Actor() actor: string | null,
  ): Promise<RunRef & CommandReceipt> {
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
      },
    );
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/answers')
  answers(
    @Param('key') key: string,
    @Body() body: AnswersBody,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<FlowView & CommandReceipt> {
    return dispatchCommand(this.commands, 'answer', key, { answers: body.answers, source: 'person' }, idempotencyKey, {
      expectedRevision: body.expectedRevision,
      actor,
    });
  }

  @Post('runs/:key/steps/:step/replay')
  async replay(
    @Param('key') key: string,
    @Param('step') step: string,
    @Body() body: ReplayBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<RunRef & CommandReceipt> {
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
    @Param('key') key: string,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Actor() actor: string | null,
    @Body() body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<RunRef & CommandReceipt> {
    const result = await dispatchCommand<RunRef>(this.commands, 'stop', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
      actor,
    });
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/skip-task')
  skipTask(
    @Param('key') key: string,
    @Body() body: SkipTaskBody,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<RunRef & CommandReceipt> {
    return dispatchCommand(this.commands, 'skip', key, { taskId: body.taskId }, idempotencyKey, {
      expectedRevision: body.expectedRevision,
    });
  }

  @Delete('runs/:key')
  remove(
    @Param('key') key: string,
    @Body() body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<RemovedRunView & CommandReceipt> {
    return dispatchCommand(this.commands, 'remove', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
    });
  }

  @Post('runs/:key/rebase')
  async rebase(
    @Param('key') key: string,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Body() body?: CommandInput,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<RunRef & CommandReceipt> {
    const result = await dispatchCommand<RunRef>(this.commands, 'rebase', key, {}, idempotencyKey, {
      expectedRevision: body?.expectedRevision,
      actor,
    });
    response.status(httpStatus(result));
    return result;
  }

  @Post('runs/:key/projects')
  addProject(
    @Param('key') key: string,
    @Body() body: AddProjectBody,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ProjectsView & CommandReceipt> {
    return dispatchCommand(this.commands, 'projects', key, { name: body.name ?? '' }, idempotencyKey, {
      expectedRevision: body.expectedRevision,
    });
  }

  @Post('runs/:key/resume')
  async resume(
    @Param('key') key: string,
    @Body() body: ResumeBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Headers('idempotency-key') idempotencyKey?: string,
    @Actor() actor?: string | null,
  ): Promise<RunRef & CommandReceipt> {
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
