import Joi from 'joi';
import { Body, Controller, Delete, Get, Logger, Param, Patch, Post } from '@nestjs/common';
import { Actor } from '../../auth/guard/actor.decorator';
import { Clock } from '../../core/clock';
import {
  addItemBody,
  addRepositoryBody,
  addRequirementsBody,
  addTasksBody,
  changeTaskBody,
  closeRequirementBody,
  createBacklogBody,
  milestoneNumber,
  moveItemBody,
  moveMilestoneBody,
  proposeMilestoneBody,
  recordDecisionBody,
  requirementRef,
  taskSlug,
} from '../../core/input/backlog-inputs';
import { input } from '../../core/input/pipe';
import { PhaseTimes, SLOW_MS } from '../../core/output/phase-times';
import type {
  BacklogDecisionView,
  BacklogSubtaskView,
  BacklogSummary,
  BacklogTaskDetail,
  BacklogView,
} from '../../contract/backlog/backlog';
import type {
  AddItemBody,
  AddRepositoryBody,
  AddRequirementsBody,
  AddTaskBody,
  ChangeTaskBody,
  CloseRequirementBody,
  CreateBacklogBody,
  MoveItemBody,
  MoveMilestoneBody,
  ProposeMilestoneBody,
  RecordDecisionBody,
} from '../../contract/commands/backlog-actions';
import { BacklogActions } from '../../pipeline/backlog/actions/actions';
import { BacklogQueries } from '../../pipeline/backlog/queries';

const backlogName = Joi.string().min(1);

@Controller('backlogs')
export class BacklogsController {
  private readonly logger = new Logger(BacklogsController.name);

  constructor(
    private readonly actions: BacklogActions,
    private readonly queries: BacklogQueries,
    private readonly clock: Clock,
  ) {}

  @Post()
  create(@Actor() actor: string | null, @Body(input(createBacklogBody)) body: CreateBacklogBody): Promise<BacklogView> {
    return this.actions.createBacklog(actor, body);
  }

  @Get()
  async list(): Promise<BacklogSummary[]> {
    const phases = new PhaseTimes(this.clock);
    const summaries = await this.queries.list(phases);
    if (phases.took() > SLOW_MS) {
      this.logger.warn(`GET /backlogs took ${phases.took()} ms: ${phases.line()}`);
    }
    return summaries;
  }

  @Get(':name')
  async view(@Param('name', input(backlogName)) name: string): Promise<BacklogView> {
    const phases = new PhaseTimes(this.clock);
    const view = await this.queries.view(name, phases);
    if (phases.took() > SLOW_MS) {
      this.logger.warn(`GET /backlogs/${name} took ${phases.took()} ms: ${phases.line()}`);
    }
    return view;
  }

  @Get(':name/tasks/:slug')
  taskDetail(
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogTaskDetail> {
    return this.queries.taskDetail(name, slug);
  }

  @Get(':name/decisions')
  decisions(@Param('name', input(backlogName)) name: string): Promise<BacklogDecisionView[]> {
    return this.queries.decisions(name);
  }

  @Get(':name/tasks/:slug/subtasks')
  subtaskLines(
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogSubtaskView[]> {
    return this.queries.subtaskLines(name, slug);
  }

  @Post(':name/run')
  run(@Actor() actor: string | null, @Param('name', input(backlogName)) name: string): Promise<BacklogView> {
    return this.actions.runBacklog(actor, name);
  }

  @Post(':name/pause')
  pause(@Actor() actor: string | null, @Param('name', input(backlogName)) name: string): Promise<BacklogView> {
    return this.actions.pause(actor, name);
  }

  @Delete(':name/pause')
  unpause(@Actor() actor: string | null, @Param('name', input(backlogName)) name: string): Promise<BacklogView> {
    return this.actions.unpause(actor, name);
  }

  @Post(':name/repositories')
  addRepository(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(addRepositoryBody)) body: AddRepositoryBody,
  ): Promise<BacklogView> {
    return this.actions.addRepository(actor, name, body);
  }

  @Post(':name/decisions')
  recordDecision(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(recordDecisionBody)) body: RecordDecisionBody,
  ): Promise<BacklogView> {
    return this.actions.recordDecision(actor, name, body);
  }

  @Post(':name/milestones')
  proposeMilestone(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(proposeMilestoneBody)) body: ProposeMilestoneBody,
  ): Promise<BacklogView> {
    return this.actions.proposeMilestone(actor, name, body);
  }

  @Patch(':name/milestones/:number')
  moveMilestone(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('number', input(milestoneNumber)) number: number,
    @Body(input(moveMilestoneBody)) body: MoveMilestoneBody,
  ): Promise<BacklogView> {
    return this.actions.moveMilestone(actor, name, number, body);
  }

  @Post(':name/milestones/:number/run')
  runMilestone(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('number', input(milestoneNumber)) number: number,
  ): Promise<BacklogView> {
    return this.actions.runMilestone(actor, name, number);
  }

  @Post(':name/milestones/:number/accept')
  acceptMilestone(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('number', input(milestoneNumber)) number: number,
  ): Promise<BacklogView> {
    return this.actions.acceptMilestone(actor, name, number);
  }

  @Post(':name/milestones/:number/requirements')
  addRequirements(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('number', input(milestoneNumber)) number: number,
    @Body(input(addRequirementsBody)) body: AddRequirementsBody,
  ): Promise<BacklogView> {
    return this.actions.addRequirements(actor, name, number, body);
  }

  @Post(':name/requirements/:ref/close')
  closeRequirement(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('ref', input(requirementRef)) ref: string,
    @Body(input(closeRequirementBody)) body: CloseRequirementBody,
  ): Promise<BacklogView> {
    return this.actions.closeRequirement(actor, name, ref, body);
  }

  @Post(':name/tasks')
  addTasks(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(addTasksBody)) body: AddTaskBody[],
  ): Promise<BacklogView> {
    return this.actions.addTasks(actor, name, body);
  }

  @Patch(':name/tasks/:slug')
  changeTask(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
    @Body(input(changeTaskBody)) body: ChangeTaskBody,
  ): Promise<BacklogView> {
    return this.actions.changeTask(actor, name, slug, body);
  }

  @Delete(':name/tasks/:slug')
  deleteTask(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogView> {
    return this.actions.deleteTask(actor, name, slug);
  }

  @Post(':name/tasks/:slug/skip')
  skipTask(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogView> {
    return this.actions.skipTask(actor, name, slug);
  }

  @Post(':name/tasks/:slug/merge')
  mergeTask(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogView> {
    return this.actions.mergeTask(actor, name, slug);
  }

  @Post(':name/tasks/:slug/run')
  runTaskNow(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogView> {
    return this.actions.runTaskNow(actor, name, slug);
  }

  @Post(':name/items')
  addItem(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(addItemBody)) body: AddItemBody,
  ): Promise<BacklogView> {
    return this.actions.addItem(actor, name, body);
  }

  @Patch(':name/items/:slug')
  moveItem(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
    @Body(input(moveItemBody)) body: MoveItemBody,
  ): Promise<BacklogView> {
    return this.actions.moveItem(actor, name, slug, body);
  }

  @Delete(':name/items/:slug')
  dropItem(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Param('slug', input(taskSlug)) slug: string,
  ): Promise<BacklogView> {
    return this.actions.dropItem(actor, name, slug);
  }
}
