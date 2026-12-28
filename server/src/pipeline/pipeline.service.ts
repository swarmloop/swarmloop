import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { RunStop } from '../agent/run/stop';
import type { RunEntity } from '../history/entities';
import { RunRepository } from '../history/runs/run.repository';
import { BacklogRepository } from '../history/backlog/backlog.repository';
import { PlanChatStore } from '../history/backlog/plan-chat.store';
import { storedState } from '../history/run-state';
import { waitsOnMerge } from '../contract/states/waits';
import { DocumentRepository } from '../history/documents/document.repository';
import { VisitRepository } from '../history/visits/visit.repository';
import { SandboxService } from '../sandbox/sandbox.service';
import { Clock } from '../core/clock';
import { ProjectAppendService } from '../steps/prepare/project-append.service';
import { RequirementsStep } from '../steps/requirements/requirements.step';
import { StepRegistry } from '../steps/step.registry';
import { PipelineResult, isStep, StepOptions } from '../core/errors/pipeline-result';
import type { RunOutcome } from '../core/errors/run-outcome';
import { refusedOutcome } from '../core/errors/run-outcome';
import { StepName } from '../contract/steps/steps';
import { SwarmloopError } from '../core/errors/swarmloop-error';
import { RunGuards } from './lifecycle/run-guards';
import { StartGate } from './commands/start-gate';
import { AgentDoor } from '../steps/shared/agent-start/agent-door';
import { SubtaskPort } from './subtasks/port';
import { RunDriver } from './lifecycle/driving/run-driver';
import { RunInstructions } from './lifecycle/run-instructions';
import { PlaceKeeper } from './places/place-keeper';
import { RunMoves } from '../steps/shared/base-moves/run-moves';
import { Reconciler } from './reconciler/reconciler';
import { RunLifecycle } from './lifecycle/run-lifecycle';
import { LimitRelease } from '../steps/shared/limits/limit-release';
import { MergeRequestDrafts } from '../steps/merge-request/draft';
import { ReportRefresh } from '../steps/shared/reports/report-refresh';
import type { SubtaskStart } from '../steps/shared/subtasks/subtask-ops';
import { PlannerTurns } from './planner/turns';
import { RunReopen } from './lifecycle/run-reopen';
import { PlannerOwnTurn } from './planner/own-turn';
import { closeOpenQuestions } from './planner/skipped-questions';

@Injectable()
export class PipelineService implements OnApplicationBootstrap {
  private readonly instructions: RunInstructions;
  private readonly driver: RunDriver;
  private readonly lifecycle: RunLifecycle;

  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    visits: VisitRepository,
    private readonly requirements: RequirementsStep,
    private readonly registry: StepRegistry,
    sandbox: SandboxService,
    config: AppConfig,
    clock: Clock,
    private readonly runStop: RunStop,
    projects: ProjectAppendService,
    reconciler: Reconciler,
    guards: RunGuards,
    gate: StartGate,
    door: AgentDoor,
    subtasks: SubtaskPort,
    private readonly drafts: MergeRequestDrafts,
    limits: LimitRelease,
    reportRefresh: ReportRefresh,
    private readonly turns: PlannerTurns,
    private readonly reopening: RunReopen,
    private readonly ownTurn: PlannerOwnTurn,
    private readonly chat: PlanChatStore,
    backlogs: BacklogRepository,
    keeper: PlaceKeeper,
    moves: RunMoves,
  ) {
    this.instructions = new RunInstructions(runs, documents, registry);
    this.driver = new RunDriver(
      runs,
      documents,
      registry,
      config,
      visits,
      runStop,
      clock,
      projects,
      guards,
      gate,
      door,
      subtasks,
      limits,
      reportRefresh,
      turns,
      moves,
    );
    this.lifecycle = new RunLifecycle(
      runs,
      documents,
      registry,
      config,
      visits,
      runStop,
      clock,
      sandbox,
      requirements,
      this.driver,
      this.instructions,
      reconciler,
      gate,
      backlogs,
      keeper,
    );
  }

  onApplicationBootstrap(): Promise<void> {
    return this.lifecycle.onApplicationBootstrap();
  }

  async run(key: string, options: StepOptions = {}): Promise<PipelineResult> {
    const saved = await this.driver.savedStep(
      key,
      (value) => this.lifecycle.keyError(value),
      (value) => this.lifecycle.busy(value),
    );
    if ('exitCode' in saved) return saved;
    return this.start(saved.step, key, options);
  }

  async runThrough(key: string, options: StepOptions = {}): Promise<PipelineResult> {
    const saved = await this.driver.savedStep(
      key,
      (value) => this.lifecycle.keyError(value),
      (value) => this.lifecycle.busy(value),
    );
    if ('exitCode' in saved) return saved;
    return this.driver.drive(saved.step, key, options);
  }

  stop(key: string, by?: string): Promise<RunOutcome> {
    return this.lifecycle.stop(key, by);
  }

  /** Halts the work a run has in flight, as a replay does, and stores no stop. */
  async halt(key: string): Promise<{ kind: 'stopped' } | null> {
    const run = await this.runs.findRun(key);
    return run ? this.lifecycle.stopRunning(key, run) : null;
  }

  async replay(key: string, name: string, prompt: string, start?: SubtaskStart): Promise<RunOutcome> {
    const invalid = this.lifecycle.keyError(key);
    if (invalid) return refusedOutcome(invalid);
    if (!isStep(name) || name === 'done') return { kind: 'refused', message: `${name} is unknown` };
    const text = prompt.trim();
    if (!text) return { kind: 'refused', message: 'prompt is missing' };
    const run = await this.runs.findRun(key);
    if (!run) return { kind: 'refused', message: `${key} is missing` };
    const stopped = await this.lifecycle.stopRunning(key, run);
    if (stopped) return stopped;
    const fresh = (await this.runs.findRun(key)) ?? run;
    const full = await this.instructions.storeInstructions(fresh, name, text, start?.by ?? 'person');
    const failed = await this.backToDraft(fresh);
    if (failed) return failed;
    await closeOpenQuestions(
      { documents: this.documents, chat: this.chat, runs: this.runs },
      fresh,
      `started again from ${name}`,
    );
    await this.runs.release(fresh, { status: 'waiting', currentStep: name });
    this.runStop.clear(key);
    return this.startDetached(key, {
      ...this.registryPromptOptions(name, full),
      ...(start ? { startBy: start.by, level: start.level } : {}),
    });
  }

  /**
   * A message to a run no step drives, taken in a pass of its own. A done run takes it in the plan step's turn, and
   * only a reply with a plan reopens it, with its merge requests back to draft; a reply without one leaves it as it is.
   * Any other run takes it in the planner's own turn, which answers and may resume or replay. An `outage` key names
   * the model host wait a timed retry answers.
   */
  takeMessages(key: string, outage?: string): void {
    this.turns.background(async () => {
      const run = await this.runs.findRun(key);
      const held = run ? storedState(run) : null;
      if (run && held && !waitsOnMerge(held.state, held.reason)) {
        // A start that is in flight takes the message at its next hop, as a held run does.
        await this.ownTurn.take(key, () => this.lifecycle.busy(key), outage);
        return;
      }
      const outcome = await this.turns.take(key, () => this.step('plan', key, { auto: true }), new Set());
      if (outcome === 'changed') await this.reopening.reopen(key, (name) => this.startDetached(name));
    });
  }

  /** A run's own pending stop, whose model host wait has come, taken again in the planner's own turn, in the background. */
  takeStop(key: string): void {
    this.ownTurn.background(key);
  }

  /** Work resumes: the merge requests of the run are drafts again before it starts. */
  private async backToDraft(run: RunEntity): Promise<RunOutcome | null> {
    try {
      await this.drafts.backToDraft(run);
      return null;
    } catch (error) {
      return { kind: 'refused', message: error instanceof SwarmloopError ? error.message : 'merge request failed' };
    }
  }

  startDetached(key: string, options: StepOptions = {}, only?: StepName): Promise<RunOutcome> {
    return this.lifecycle.startDetached(key, options, only);
  }

  async step(name: string, key: string, options: StepOptions = {}): Promise<PipelineResult> {
    const invalid = this.lifecycle.keyError(key);
    if (invalid) return invalid;
    if (!isStep(name)) return { exitCode: 1, message: `${name} is unknown` };
    return this.start(name, key, options);
  }

  claimed(key: string): boolean {
    return this.lifecycle.claimed(key);
  }

  private start(name: StepName, key: string, options: StepOptions): Promise<PipelineResult> {
    return this.driver.start(name, key, options, (value) => this.lifecycle.busy(value));
  }

  private registryPromptOptions(name: StepName, prompt: string): StepOptions {
    return this.registry.get(name)?.capabilities.prompt ? { prompt } : {};
  }
}
