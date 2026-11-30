import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { Clock } from '../../core/clock';
import { AppConfig } from '../../config/env/env';
import { assertWorkPath } from '../request/work-path';
import { assertRunId, phaseNames, projectsOf } from './run-input';
import type { StoredAgents } from '../../contract/api';
import { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { FlowRepository } from '../../history/documents/flow.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { StartGate } from '../../pipeline/commands/start-gate';
import { assertKey, isStep, nextSessionKey, ticketKey } from '../../core/errors/pipeline-result';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import type { SubtaskStart } from '../../steps/shared/subtasks/subtask-ops';
import { SubtaskClose } from './subtask-close';
import { storedState, writeRunState } from '../../history/run-state';
import { PhaseName, pipelineStepOf, STEPS } from '../../contract/steps/steps';
import { REASON } from '../../contract/states/run-state';
import { stoppedReason } from '../../pipeline/commands/stop-close';
import { checkBlockResumeStep } from '../../steps/shared/visits/check-block-resume';
import { ERROR_CODES, SUBTASK_WAIT_CODES } from '../../contract/reasons/error-codes';
import { RunFolders } from '../../pipeline/lifecycle/run-folders';
import { ProjectAppendService } from '../../steps/prepare/project-append.service';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { type IssueTracker, runKeys } from '../../integrations/issue-tracker/issue-tracker';
import { ISSUE_TRACKER } from '../../integrations/issue-tracker/tokens';
import {
  CreateRunBody,
  TicketKeysBody,
  TicketKeysView,
  ProjectsView,
  RemovedRunView,
  RunRef,
} from '../../contract/api';
import { requireRun, RunQueriesService } from '../run-queries/run-queries.service';

/** What `plan` decided for a new run. It is the payload of the start command. */
export interface StartPlan {
  key: string;
  prompt?: string;
  path?: string;
  phases: PhaseName[];
  phasesGiven: boolean;
  projects: string[];
  created?: boolean;
  /** Set for a subtask: the run row is made with these values, the person of its parent included. */
  parentRunId?: number;
  taskId?: string;
  startedBy?: string | null;
  /** The parent's stored agents, copied to its subtask. */
  agents?: StoredAgents | null;
  /** The planner may split the run into subtasks. Never set for a subtask. */
  split?: boolean;
}

@Injectable()
export class RunCommandsService {
  constructor(
    private readonly runs: RunRepository,
    private readonly flows: FlowRepository,
    private readonly pipeline: PipelineService,
    private readonly projects: ProjectAppendService,
    private readonly folders: RunFolders,
    private readonly queries: RunQueriesService,
    private readonly clock: Clock,
    private readonly config: AppConfig,
    @Inject(ISSUE_TRACKER) private readonly tracker: IssueTracker,
    private readonly subtasks: SubtaskPort,
    private readonly closing: SubtaskClose,
    private readonly gate: StartGate,
  ) {}

  async addProject(key: string, name: string): Promise<ProjectsView> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestException('name is missing');
    }
    await requireRun(this.runs, key);
    try {
      return await this.projects.add(key, trimmed);
    } catch (error) {
      if (error instanceof SwarmloopError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  /** The keys a run with this prompt and run id would fetch from the tracker. */
  async ticketKeys(body: TicketKeysBody, actor?: string | null): Promise<TicketKeysView> {
    return { keys: await runKeys(this.tracker, body.key?.trim() ?? '', body.prompt ?? '', actor) };
  }

  /**
   * The checks of a new run, and the session it opens. Nothing is written. `keepKey` plans the run row that already
   * holds the key, a planned backlog task, instead of opening the next session of that key.
   */
  async plan(body: CreateRunBody, actor?: string | null, keepKey = false): Promise<StartPlan> {
    const prompt = body.prompt?.trim() || undefined;
    const given = body.key?.trim() ?? '';
    if (!given && !prompt) {
      throw new BadRequestException('prompt is missing');
    }
    const phases = phaseNames(body.phases);
    let key =
      given || (await this.tracker.ticketKeys(prompt ?? '', actor))[0] || `run-${this.clock.now().toString(36)}`;
    assertRunId(key);
    const path = body.path?.trim() || undefined;
    if (path) {
      assertWorkPath(path, this.config);
    }
    const opened = keepKey ? { key, run: await this.runs.findRun(key) } : await this.openSession(key);
    key = opened.key;
    const existing = opened.run;
    if (!path && !prompt && !existing?.prompt) {
      throw new BadRequestException('prompt is missing');
    }
    const projects = projectsOf(body.projects, existing?.projects, path);
    return {
      key,
      prompt,
      path,
      phases,
      phasesGiven: body.phases !== undefined,
      projects,
      split: this.splits(body),
    };
  }

  async start(body: CreateRunBody): Promise<RunRef> {
    return this.startPlanned(await this.plan(body));
  }

  /** Starts the planned run. `created` says the command path made the run row just now. */
  async startPlanned(plan: StartPlan): Promise<RunRef> {
    const { key, prompt, path, phases, projects } = plan;
    const existing = plan.created ? null : await this.runs.findRun(key);
    if (!existing && plan.parentRunId !== undefined) {
      // The row only links the subtask to its parent; the run still starts as a new one.
      await this.runs.openSubtask(
        key,
        plan.parentRunId,
        plan.taskId ?? '',
        plan.startedBy ?? null,
        plan.agents ?? null,
      );
    } else if (!existing && plan.split && !path) {
      await this.runs.openSplit(key);
    }
    if (!existing || (plan.phasesGiven && !this.runs.held(existing))) {
      await this.flows.noteFlow(key, phases, null);
    }
    const acceptsPrompt = !existing || existing.currentStep === 'requirements';
    if (prompt && (path || !acceptsPrompt)) {
      await this.rememberPrompt(key, prompt);
    }
    const result = path
      ? await this.pipeline.startDetached(key, { path, phases }, 'code-review')
      : await this.pipeline.startDetached(key, acceptsPrompt ? { prompt, projects, phases } : { projects, phases });
    return this.accepted(key, result);
  }

  async replay(key: string, step: string, prompt: string, phases?: string[], start?: SubtaskStart): Promise<RunRef> {
    const name = pipelineStepOf(step);
    if (!isStep(name) || name === 'done') {
      throw new BadRequestException(`${step} is unknown`);
    }
    const text = prompt.trim();
    if (!text) {
      throw new BadRequestException('prompt is missing');
    }
    const run = await requireRun(this.runs, key);
    if (start && start.by !== 'person' && (await this.gate.stopped(run))) {
      throw new ConflictException(`${key} is stopped. ${name} was not started; only a person's Resume starts it`);
    }
    if (STEPS.indexOf(name) <= STEPS.indexOf('plan-improve')) {
      await this.dropSubtasks(run);
    }
    await this.runs.bumpGeneration(key);
    if (phases !== undefined) {
      await this.flows.noteFlow(key, phaseNames(phases), name);
    }
    const result = start
      ? await this.pipeline.replay(key, name, text, start)
      : await this.pipeline.replay(key, name, text);
    return this.accepted(key, result);
  }

  async stop(key: string, by?: string): Promise<RunRef> {
    const run = await requireRun(this.runs, key);
    const result = await this.pipeline.stop(key, by);
    if (result.exitCode !== 0) {
      throw new ConflictException(result.message);
    }
    if (run.split) {
      await this.holdParent(key, by);
      await this.subtasks.stopAll(run, by);
    }
    return { key, status: 'stopped' };
  }

  /** A parent that waits between passes, or that a blocked subtask holds, is stopped for good: no pass starts a subtask until Resume. */
  private async holdParent(key: string, by?: string): Promise<void> {
    const fresh = await this.runs.findRun(key);
    const code = fresh ? storedState(fresh).reason?.code : undefined;
    const held = fresh && storedState(fresh).state === 'waiting';
    const between = held && SUBTASK_WAIT_CODES.some((wait) => wait === code);
    if (fresh && (between || (held && code === ERROR_CODES.SUBTASK_BLOCKED))) {
      await this.runs.release(fresh, {
        status: 'stopped',
        reason: stoppedReason(by),
        stepStartedAt: null,
      });
    }
  }

  /** Stops the parent and removes the runs and worktrees of its subtasks. A parent without subtasks is as it was. */
  private async dropSubtasks(parent: RunEntity): Promise<void> {
    if (!parent.split) return;
    await this.pipeline.stop(parent.key);
    await this.holdParent(parent.key);
    await this.closing.removeAll(parent);
  }

  async remove(key: string): Promise<RemovedRunView> {
    try {
      assertKey(key);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'run id is invalid');
    }
    const run = await requireRun(this.runs, key);
    if (run.backlogId !== null) {
      throw new ConflictException(
        `${key} is the run of a backlog task: delete the task, or skip it once it has started`,
      );
    }
    const stopped = await this.pipeline.stop(key);
    if (stopped.exitCode !== 0) {
      throw new ConflictException(stopped.message);
    }
    if (run.split) {
      await this.holdParent(key);
      await this.closing.removeAll(run);
    }
    await this.folders.remove(key);
    await this.runs.remove(run);
    return { key };
  }

  /** Resumes the run. `start` says who asks; the person's routes give none. */
  async resume(key: string, prompt?: string, start?: SubtaskStart): Promise<RunRef> {
    const view = await this.queries.flow(key);
    if (view.resume === 'need-answers') {
      throw new BadRequestException('answers are missing');
    }
    if (view.resume === 'blocked') {
      throw new ConflictException('run is blocked');
    }
    const pass = await this.subtasks.hasPass(key);
    if (view.resume === 'running') {
      if (pass) {
        return { key, status: 'started' };
      }
      throw new ConflictException(`${key} is already running`);
    }
    if (view.resume === 'done') {
      return { key, status: 'done' };
    }
    const run = await this.runs.findRun(key);
    if (run?.split && (!start || start.by === 'person') && storedState(run).state === 'stopped') {
      await this.subtasks.resumeStopped(run);
    }
    const result = await this.startResumed(key, run, prompt, start);
    if (pass && result.message.includes('already running')) {
      return { key, status: 'started' };
    }
    return this.accepted(key, result);
  }

  /**
   * Starts the run's step. The Resume a person or a planner asks for on a block from a repeated check returns to
   * implementation, wherever it was written; the machine's restart after a move gives the run a new tree and runs its step.
   */
  private startResumed(key: string, run: RunEntity | null, prompt?: string, start?: SubtaskStart) {
    const options = {
      ...(prompt?.trim() ? { prompt: prompt.trim() } : {}),
      ...(start ? { startBy: start.by, level: start.level } : {}),
    };
    const asked = run && start?.by !== 'machine' && storedState(run).reason?.code === REASON.checkFailed;
    const step = asked ? checkBlockResumeStep(run) : null;
    return step && step !== run?.currentStep
      ? this.pipeline.startDetached(key, options, step)
      : this.pipeline.startDetached(key, options);
  }

  /** New run always opens the next free session. Resume keeps the current one. */
  private async openSession(key: string): Promise<{ key: string; run: RunEntity | null }> {
    const ticket = ticketKey(key);
    const family = (await this.runs.listRuns()).filter((run) => ticketKey(run.key) === ticket);
    const session = nextSessionKey(
      ticket,
      family.map((run) => run.key),
    );
    return { key: session, run: await this.runs.findRun(session) };
  }

  /** A subtask never splits. A new run follows `split` in its body, else the server's `SPLIT`. */
  private splits(body: CreateRunBody): boolean {
    return body.split ?? this.config.env.SPLIT === 'auto';
  }

  private async rememberPrompt(key: string, prompt: string): Promise<void> {
    const existing = await this.runs.findRun(key);
    if (existing) {
      await this.runs.change(key, (row) => {
        if (!this.runs.held(row)) row.prompt = prompt;
      });
      return;
    }
    await this.runs.begin(key, 'code-review');
    await this.runs.change(key, (created) => {
      writeRunState(created, { status: 'waiting' });
      created.prompt = prompt;
      created.stepStartedAt = null;
    });
  }

  demandStart(result: { exitCode: number; message: string }): void {
    if (result.exitCode === 0) {
      return;
    }
    if (result.message.includes('already running')) {
      throw new ConflictException(result.message);
    }
    throw new BadRequestException(result.message);
  }

  accepted(key: string, result: { exitCode: number; message: string }): RunRef {
    this.demandStart(result);
    if (result.message.endsWith('is done')) {
      return { key, status: 'done' };
    }
    return { key, status: 'started' };
  }
}
