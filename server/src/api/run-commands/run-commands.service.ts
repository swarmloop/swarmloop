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
import type { RunOutcome } from '../../core/errors/run-outcome';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import type { SubtaskStart } from '../../steps/shared/subtasks/subtask-ops';
import { SubtaskClose } from './subtask-close';
import { storedState, writeRunState } from '../../history/run-state';
import { PhaseName, pipelineStepOf, stepsOf, STEPS, type StepName } from '../../contract/steps/steps';
import { isEpic } from '../../contract/steps/subtask';
import { REASON } from '../../contract/states/run-state';
import { checkBlockResumeStep } from '../../steps/shared/visits/check-block-resume';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { RunFolders } from '../../pipeline/lifecycle/run-folders';
import { ProjectAppendService } from '../../steps/prepare/project-append.service';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { runBusy } from '../../history/commands/run-busy';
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
import { RunStop } from '../../agent/run/stop';

/** The refusal of a Remove, a Replay or a Resume that a Stop overtook: the command changed nothing. */
function stoppedWhile(key: string, command: 'removal' | 'replay' | 'resume'): string {
  const past = { removal: 'removed', replay: 'replayed', resume: 'resumed' }[command];
  return `${key} was not ${past}: it was stopped while the ${command} waited`;
}

function refusedWhile(key: string, command: 'removal' | 'replay' | 'resume'): ConflictException {
  return new ConflictException(stoppedWhile(key, command));
}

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
    private readonly runStop: RunStop,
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

  async replay(
    key: string,
    step: string,
    prompt: string,
    phases?: string[],
    start?: SubtaskStart,
    commandId?: string,
  ): Promise<RunRef> {
    const name = pipelineStepOf(step);
    if (!isStep(name) || name === 'done') {
      throw new BadRequestException(`${step} is unknown`);
    }
    const text = prompt.trim();
    if (!text) {
      throw new BadRequestException('prompt is missing');
    }
    const run = await requireRun(this.runs, key);
    await this.refuseStoppedStart(key, name, start);
    // Runs once the step has left: nothing of the replay starts, moves or removes before it. A Stop that was still at
    // work when the replay asked may have stored the run stopped meanwhile, so the start is checked again here.
    const before = async (stopped: () => boolean): Promise<void> => {
      await this.refuseStoppedStart(key, name, start);
      if (STEPS.indexOf(name) <= STEPS.indexOf('plan-improve')) {
        await this.dropSubtasks(await requireRun(this.runs, key), name, stopped);
      }
      await this.runs.bumpGeneration(key, commandId);
      if (phases !== undefined) {
        await this.flows.noteFlow(key, phaseNames(phases), name);
      }
      const kept = phases !== undefined ? phaseNames(phases) : await this.flows.activePhases(run.id);
      await this.runs.dropAgain(run, stepsOf(name, kept));
    };
    const result = await this.pipeline.replay(key, name, text, start, before, commandId);
    return this.accepted(key, result);
  }

  async stop(key: string, by?: string): Promise<RunRef> {
    const run = await requireRun(this.runs, key);
    const result = await this.pipeline.stop(key, by);
    if (result.kind === 'refused') {
      throw new ConflictException(result.message);
    }
    if (isEpic(run)) {
      await this.subtasks.stopAll(run, by);
    }
    return { key, status: result.kind };
  }

  /** Only a person's word starts a stopped run: any other start of a run that reads stopped is refused, and nothing starts. */
  private async refuseStoppedStart(key: string, name: string, start?: SubtaskStart): Promise<void> {
    if (start && start.by !== 'person' && (await this.gate.stopped({ key }))) {
      throw new ConflictException(`${key} is stopped. ${name} was not started; only a person's Resume starts it`);
    }
  }

  /**
   * Removes the runs and worktrees of a parent's subtasks, once its step has left (the replay's `before`). No stop is
   * stored: the replay moves the parent to the replayed step. A replay from plan or plan-improve keeps the runs of the
   * tasks that have started, as the plan keeps those tasks; an earlier step removes every one. A parent without subtasks
   * is as it was. A Stop that overtakes the removal refuses the replay before any part is removed.
   */
  private async dropSubtasks(parent: RunEntity, step: StepName, stopped: () => boolean): Promise<void> {
    if (!isEpic(parent)) return;
    const removed =
      STEPS.indexOf(step) >= STEPS.indexOf('plan')
        ? await this.closing.removeNotStarted(parent, stopped)
        : await this.closing.removeAll(parent, stopped);
    if (!removed) throw refusedWhile(parent.key, 'replay');
  }

  /**
   * Removes a run and everything of it. An epic's parts go with it, and their open merge requests close first, as a
   * removal always closed them. With `keepRequests` no merge request closes: the parts go without the close, and the
   * run's own requests stay open.
   */
  async remove(key: string, keepRequests = false): Promise<RemovedRunView> {
    try {
      assertKey(key);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'run id is invalid');
    }
    const run = await requireRun(this.runs, key);
    // Runs once the step has left: nothing is deleted before it, and no stop is stored.
    const interrupted = await this.pipeline.interrupt(key, { command: 'remove' });
    if (interrupted.kind === 'stopped') throw refusedWhile(key, 'removal');
    const { hold } = interrupted;
    try {
      if (hold.stopped()) throw refusedWhile(key, 'removal');
      if (isEpic(run)) {
        if (keepRequests) await this.subtasks.removeAll(run);
        else if (!(await this.closing.removeAll(run, () => hold.stopped()))) throw refusedWhile(key, 'removal');
      }
      // A Stop that came while the parts went leaves the run's folders and row as they are.
      if (hold.stopped()) throw refusedWhile(key, 'removal');
      await this.folders.remove(key);
      await this.runs.remove(run);
    } finally {
      hold.release();
    }
    return { key };
  }

  /** Resumes the run. `start` says who asks; the person's routes give none. */
  async resume(key: string, prompt?: string, start?: SubtaskStart): Promise<RunRef> {
    if (this.runStop.halted(key) && this.pipeline.claimed(key)) await this.untilLeft(key);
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
      throw runBusy(key);
    }
    if (view.resume === 'done') {
      return { key, status: 'done' };
    }
    const run = await this.runs.findRun(key);
    if (run && isEpic(run) && (!start || start.by === 'person') && storedState(run).state === 'stopped') {
      await this.subtasks.resumeStopped(run);
    }
    const result = await this.startResumed(key, run, prompt, start);
    if (pass && result.kind === 'refused' && result.code === ERROR_CODES.RUN_BUSY) {
      return { key, status: 'started' };
    }
    return this.accepted(key, result);
  }

  /**
   * Waits for the drive of a halted run to leave, then releases the hold: the Resume reads the run as the drive left it.
   * A Stop that overtakes the wait refuses the Resume, which changes nothing.
   */
  private async untilLeft(key: string): Promise<void> {
    const interrupted = await this.pipeline.interrupt(key, { command: 'resume' });
    if (interrupted.kind === 'stopped') throw new ConflictException(stoppedWhile(key, 'resume'));
    try {
      if (interrupted.hold.stopped()) throw new ConflictException(stoppedWhile(key, 'resume'));
    } finally {
      interrupted.hold.release();
    }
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

  /**
   * Throws when a start was refused: the one typed refusal when the run is already running, a 400 for any other.
   * Returns the outcome of a start that was not refused.
   */
  demandStart(key: string, outcome: RunOutcome): Exclude<RunOutcome, { kind: 'refused' }> {
    if (outcome.kind !== 'refused') {
      return outcome;
    }
    if (outcome.code === ERROR_CODES.RUN_BUSY) {
      throw runBusy(key);
    }
    throw new BadRequestException(outcome.message);
  }

  /** The answer of a command: what the run does now, a wait's reason included. */
  accepted(key: string, outcome: RunOutcome): RunRef {
    const started = this.demandStart(key, outcome);
    return { key, status: started.kind === 'waits' ? started.for : started.kind };
  }
}
