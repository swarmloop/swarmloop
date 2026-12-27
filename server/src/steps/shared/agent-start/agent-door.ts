import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RunStop } from '../../../agent/run/stop';
import { StepStopped } from '../../../agent/run/step-stopped';
import { AppConfig } from '../../../config/env/env';
import { isSubtask } from '../../../contract/steps/subtask';
import { REASON } from '../../../contract/states/run-state';
import type { StepName } from '../../../contract/steps/steps';
import { Clock } from '../../../core/clock';
import type { StartBy, StepOptions } from '../../../core/errors/pipeline-result';
import { AgentCallTextRepository } from '../../../history/agent-calls/agent-call-text.repository';
import { PlanChatStore, pendingEscalationsOf, pendingQuestionsOf } from '../../../history/backlog/plan-chat.store';
import { DocumentRepository } from '../../../history/documents/document.repository';
import type { RunEntity } from '../../../history/entities';
import { RunRepository } from '../../../history/runs/run.repository';
import { epicsAbove } from '../../../history/runs/subtasks/epics-above';
import { root } from '../../../history/files/run-paths';
import { storedState } from '../../../history/run-state';
import { AgentStepRepository } from '../../../history/visits/agent-step.repository';
import { VisitRepository } from '../../../history/visits/visit.repository';
import { VisitStartRepository } from '../../../history/visits/visit-start.repository';
import type { VisitStartEntity } from '../../../history/visits/visit-start.entity';
import type { OpenedStep } from '../../step-run';
import type { AgentLaunchRequest } from './agent-launch-request';
import { AgentLauncher } from './agent-launcher';
import type { LaunchResult } from '../visits/result-exchange';
import { answerErrorsOf } from '../questions/stored-answer-errors';
import { refusalLine, refusalQuestion, refusalWho, sameInput, sameInputCode } from '../visits/same-input';
import { QuestionHolds } from '../questions/question-holds';
import { answeredQuestions, OPEN_ITEM_KINDS } from '../questions/open-items';
import { ARTIFACTS } from '../../contract/artifacts';
import { SpendLimit } from '../limits/spend-limit';
import { StartRefused } from './start-refused';
import type { Admission, AdmittedStart, ChainRefusal, OutsideStart } from './start-refused';
import { TurnInput } from '../visits/turn-input';
import type { TurnStart } from '../visits/turn-input';
import { readVisitInput, startInput } from '../visits/visit-input';

/** The starts of a run that a hop started, as the same-input check reads them. */
type HopStarts = VisitStartEntity[];

/** The visit a same-input check found: its number, its stored stat and the errors its answer was refused for. */
type SameDecision = { visit: number; statId: number; answerErrors?: readonly string[] };

/** A step's visit that launches an agent. */
interface StepVisit {
  opened: OpenedStep;
  step: StepName;
  options: StepOptions;
}

/**
 * The one door every agent start passes, a run's and a backlog planner turn's: a person's Stop, the spend limit
 * (MAX_RUN_USD, the run's one budget, for every start but a person's), the refusal of a start of the machine or a
 * planner on the input its last visit had, and the one rule for write tools.
 */
@Injectable()
export class AgentDoor {
  /** The last same-input refusal for each run, until the driver takes it. */
  private readonly refusals = new Map<string, ChainRefusal>();

  constructor(
    private readonly launcher: AgentLauncher,
    private readonly runs: RunRepository,
    private readonly visits: VisitRepository,
    private readonly starts: VisitStartRepository,
    private readonly documents: DocumentRepository,
    private readonly limit: SpendLimit,
    private readonly config: AppConfig,
    private readonly runStop: RunStop,
    private readonly clock: Clock,
    private readonly turns: TurnInput,
    private readonly callTexts: AgentCallTextRepository,
    readonly agentSteps: AgentStepRepository,
    private readonly holds: QuestionHolds,
    private readonly chat: PlanChatStore,
  ) {}

  /**
   * The check before a hop's agent start. A person's start goes on, past the spend limit too. A start of the machine
   * or a planner is held back by the spend limit, is not made on a run a person stopped, nor on the input the step's
   * last finished visit had, unless the person answered every open question of the run: the run waits, and the step's
   * last words go up the planners' chain as a question.
   */
  async admitStep(key: string, step: StepName, options: StepOptions, agent: boolean): Promise<Admission> {
    const by = options.startBy ?? 'person';
    const limited = by === 'person' ? null : await this.limit.spendStop(key, step);
    if (limited) return { kind: 'blocked', message: limited };
    const run = await this.runs.findRun(key);
    const reason = run ? (storedState(run).reason?.code ?? null) : null;
    if (run && by !== 'person' && (await this.stopped(run))) {
      return {
        kind: 'blocked',
        message: `${key} is stopped. ${step} was not started; only a person's Resume starts it`,
      };
    }
    if (!run || !agent) {
      return { kind: 'admitted', start: { agent: false, digest: null, rerunUnfinished: false, reason } };
    }
    const digest = await this.inputOf(run, step, options);
    const starts = await this.hopStarts(run);
    const decision = await this.hopDecision(run, step, digest, await this.comparedCode(run, by), starts);
    const answered = by === 'machine' && decision.kind === 'same' && (await this.answeredSinceStart(run, step, starts));
    if (decision.kind === 'new' || by === 'person' || answered) {
      const rerunUnfinished = decision.kind === 'new' && decision.rerunUnfinished;
      return { kind: 'admitted', start: { agent: true, digest, rerunUnfinished, reason } };
    }
    const refusal = await this.sameInputRefusal(run, step, by, options.level, undefined, decision);
    await this.runs.release(run, {
      status: 'waiting',
      currentStep: step,
      reason: { code: REASON.sameInput, message: refusal.message },
      stepStartedAt: null,
    });
    return { kind: 'refused', ...refusal };
  }

  /** Reads the kept needs of the agents of a round that start together in one query, before the first of them starts. */
  async keepNeeds(starts: Parameters<AgentLauncher['keepNeeds']>[0]): Promise<void> {
    await this.launcher.keepNeeds(starts);
  }

  /** Records how the hop's visit was started, once its step is open. */
  async noteStep(key: string, step: StepName, start: AdmittedStart, options: StepOptions): Promise<void> {
    const run = start.agent ? await this.runs.findRun(key) : null;
    if (!run?.activeAttempt) return;
    await this.noteVisit(run, step, run.activeAttempt, options, start);
  }

  /**
   * A launch inside a step's visit. A visit the hop started has its row already and goes on as it is; any other visit
   * is checked like a hop's start and gets its row. Write tools are allowed here only.
   */
  async inVisit(visit: StepVisit, request: AgentLaunchRequest): Promise<LaunchResult> {
    const { opened, step, options } = visit;
    if (!(await this.starts.has(opened.attemptId))) {
      const by = options.startBy ?? 'person';
      const run = await this.checked(request, step, by);
      if (run) {
        const reason = storedState(run).reason?.code ?? null;
        const digest = await this.inputOf(run, step, options);
        const decision = await this.hopDecision(run, step, digest, reason, await this.hopStarts(run));
        if (decision.kind === 'same' && by !== 'person') {
          await this.refuse(request, run, step, by, options.level, undefined, decision);
        }
        await this.noteVisit(run, step, opened.attemptId, options, {
          digest,
          reason,
          rerunUnfinished: decision.kind === 'new' && decision.rerunUnfinished,
        });
      }
    }
    return this.launcher.launch(request);
  }

  /**
   * A start that is no step's visit. The rule for write tools is here and only here: code is written in a step's
   * visit, so every other start is refused write tools, before any check and with nothing written or launched.
   */
  async outside(start: OutsideStart, request: AgentLaunchRequest): Promise<LaunchResult> {
    if (request.tools === 'write') throw await this.refused(request, StartRefused.write());
    const run = await this.checked(request, start.step, start.by, start.round);
    const digest = run
      ? await startInput({ documents: this.documents, worktrees: this.worktreesOf(run) }, run, start.input)
      : null;
    if (run && start.by !== 'person') {
      await this.compareOutside(request, run, start, digest);
    }
    const startId = `start-${randomUUID()}`;
    await this.starts.note({
      runId: request.run.id,
      step: start.step,
      attemptId: startId,
      startedBy: start.by,
      level: start.by === 'planner' ? (start.level ?? null) : null,
      inputDigest: digest,
      startReason: null,
      rerunUnfinished: false,
      outside: true,
      statId: null,
      createdAt: this.clock.iso(),
    });
    start.admitted?.(startId);
    return this.launcher.launch(request);
  }

  /**
   * A backlog planner turn's start. A turn has no run, so its spend is the turn's own and its input is its brief, which
   * the backlog's last finished turn is compared with. A person's start (Resume) goes past both; the start is recorded
   * on the turn's row. Write tools are refused here as for any start that is no step's visit.
   */
  async turn(start: TurnStart, request: AgentLaunchRequest): Promise<LaunchResult> {
    if (request.tools === 'write') throw await this.refused(request, StartRefused.write());
    if (this.runStop.halted(request.key)) throw new StepStopped();
    if (start.by !== 'person') {
      const why = await this.limit.turnOverLimit(start.turnKey);
      if (why) {
        throw await this.refused(
          request,
          StartRefused.limit(`The planner's turn is over the spend limit and was not started: ${why}`),
        );
      }
      const refusal = await this.turns.refusal(start);
      if (refusal) throw await this.refused(request, StartRefused.sameInput(refusal));
    }
    await this.turns.note(start);
    return this.launcher.launch(request);
  }

  /**
   * The ask of a round of starts that must not begin half, once before its first start: the Stop, and for a start that
   * is not a person's the spend limit on the run. Over it the round is refused whole. The starts of an admitted round
   * pass `round: true` and skip the spend limit; their Stop and same-input checks stay.
   */
  async admitRound(run: Pick<RunEntity, 'id' | 'key'>, step: string, by: StartBy): Promise<void> {
    const stored = await this.storedRun(run.key, by);
    if (!stored || by === 'person') return;
    const limited = await this.spendRefusal(stored, run, step);
    if (limited) throw limited;
  }

  /** Links the start to the visit stored for it. */
  async linkVisit(startId: string, statId: number): Promise<void> {
    await this.starts.link(startId, statId);
  }

  /** The last same-input refusal the door made for a start of the run. Taking it clears it. */
  takeRefusal(key: string): ChainRefusal | null {
    const refusal = this.refusals.get(key) ?? null;
    this.refusals.delete(key);
    return refusal;
  }

  /**
   * The Stop and the spend limit, once for every start that is not a hop's. A person's Stop refuses every start; a
   * stored Stop refuses a start of the machine or a planner, and so does the spend limit, unless the start belongs to
   * a round `admitRound` admitted. A person's start goes past the limit. Returns the stored run.
   */
  private async checked(
    request: AgentLaunchRequest,
    step: string,
    by: StartBy,
    round = false,
  ): Promise<RunEntity | null> {
    const run = await this.storedRun(request.key, by);
    if (!run || by === 'person' || round) return run;
    const limited = await this.spendRefusal(run, request.run, step);
    if (limited) throw await this.refused(request, limited);
    return run;
  }

  /** The stored run of a start, after the Stop: a person's Stop holds every start, a stored one every start but a person's. */
  private async storedRun(key: string, by: StartBy): Promise<RunEntity | null> {
    if (this.runStop.halted(key)) throw new StepStopped();
    const run = await this.runs.findRun(key);
    if (run && by !== 'person' && (await this.stopped(run))) throw new StepStopped();
    return run;
  }

  /**
   * The refusal of a start on a run over MAX_RUN_USD, or null. While a step holds the run the limit is read on the
   * launch's own run; otherwise the run is blocked as a hop's start over the limit blocks it.
   */
  private async spendRefusal(run: RunEntity, owner: Pick<RunEntity, 'id'>, step: string): Promise<StartRefused | null> {
    if (run.status !== 'running') {
      const limited = await this.limit.spendStop(run.key, run.currentStep as StepName);
      return limited ? StartRefused.limit(limited) : null;
    }
    const why = await this.limit.overLimit(owner);
    if (!why) return null;
    const message = `${run.key} is over the spend limit. ${step} was not started: ${why}`;
    await this.documents.putDocument(run, 'spend', `${message}\n`);
    return StartRefused.limit(message);
  }

  /**
   * The reason code the same-input check reads for a hop's start. A machine's start of a part that waits for its planner
   * is a retry while the part's own chat holds a question or an escalation, which its planner takes before the step runs;
   * with neither there, the start is compared with the last visit like any other.
   */
  private async comparedCode(run: RunEntity, by: StartBy): Promise<string | null> {
    const code = sameInputCode(storedState(run).reason);
    if (by !== 'machine' || code !== REASON.asksPlanner || !isSubtask(run)) return code;
    const log = await this.chat.read(run.key);
    const waits = pendingQuestionsOf(log).length > 0 || pendingEscalationsOf(log).length > 0;
    return waits ? code : null;
  }

  /**
   * True when the person answered every open question of the run after the step's last start: those answers are input
   * the step has not read, so a machine's start on the same input goes on. A start with no new answer is refused. The
   * documents are read only for a start the check would refuse; the starts are the ones admitStep already read.
   */
  private async answeredSinceStart(run: RunEntity, step: string, starts: HopStarts): Promise<boolean> {
    const documents = await this.documents.latestDocuments([run.id], OPEN_ITEM_KINDS);
    if (answeredQuestions(run, documents) === null) return false;
    const last = starts.filter((start) => start.step === step).at(-1);
    const answers = documents.find((document) => document.kind === ARTIFACTS.answers.kind);
    return (answers?.createdAt ?? '') > (last?.createdAt ?? '');
  }

  /** The starts of the run that a hop started, read once for a check of the hop's start. */
  private async hopStarts(run: Pick<RunEntity, 'id'>): Promise<HopStarts> {
    return (await this.starts.forRun(run.id)).filter((start) => !start.outside);
  }

  /** Whether the start has the input of the same step's last visit that a hop started. */
  private async hopDecision(
    run: RunEntity,
    step: string,
    digest: string | null,
    reason: string | null,
    starts: HopStarts,
  ) {
    return sameInput({
      step,
      digest,
      stats: await this.statsWithErrors(run.id, step, await this.visits.listStats(run.id)),
      starts,
      reasonCode: reason,
    });
  }

  /**
   * The visits, the last visit of the step with the errors its answer was refused for: the one visit the same-input
   * check and its refusal read the errors of, so no other visit's document is read.
   */
  private async statsWithErrors<Stat extends { id: number; step: string }>(
    runId: number,
    step: string,
    stats: Stat[],
  ): Promise<(Stat & { answerErrors?: string[] })[]> {
    const last = stats.filter((stat) => stat.step === step).at(-1);
    if (!last) return stats;
    const errors = await answerErrorsOf({ documents: this.documents }, runId, [last.id]);
    return stats.map((stat) => (stat.id === last.id ? { ...stat, answerErrors: errors.get(last.id) } : stat));
  }

  /** Refuses an outside start of the machine or a planner that has the input of the last visit of its step. */
  private async compareOutside(
    request: AgentLaunchRequest,
    run: RunEntity,
    start: OutsideStart,
    digest: string | null,
  ): Promise<void> {
    const own = (await this.starts.forRun(run.id)).filter((row) => row.outside && row.step === start.step);
    const linkedStats = (await this.visits.listStats(run.id)).flatMap((stat) => {
      const linked = own.find((row) => row.statId === stat.id);
      return linked ? [{ ...stat, step: start.step, attemptId: linked.attemptId }] : [];
    });
    const stats = await this.statsWithErrors(run.id, start.step, linkedStats);
    const decision = sameInput({ step: start.step, digest, stats, starts: own, reasonCode: null });
    if (decision.kind === 'same') {
      await this.refuse(request, run, start.step, start.by, start.level, start.plannerLevel, decision);
    }
  }

  /** Keeps the refusal for the driver and throws it. A refused planner is never asked its own question again. */
  private async refuse(
    request: AgentLaunchRequest,
    run: RunEntity,
    step: string,
    by: StartBy,
    level: number | null | undefined,
    plannerLevel: number | undefined,
    decision: SameDecision,
  ): Promise<never> {
    const refusal = await this.sameInputRefusal(run, step, by, level, plannerLevel, decision);
    this.refusals.set(request.key, refusal);
    throw await this.refused(request, StartRefused.sameInput(refusal));
  }

  /** Writes the refused row of the start, with the refusal's words as its reason. Returns the refusal to throw. */
  private async refused(request: AgentLaunchRequest, refusal: StartRefused): Promise<StartRefused> {
    await this.launcher.refused(request, refusal.message);
    return refusal;
  }

  /** The words of a same-input refusal: the line, the step's last words as a question, and the level that is asked. */
  private async sameInputRefusal(
    run: RunEntity,
    step: string,
    by: StartBy,
    level: number | null | undefined,
    plannerLevel: number | undefined,
    decision: SameDecision,
  ): Promise<ChainRefusal> {
    const startLevel = plannerLevel !== undefined ? plannerLevel + 1 : by === 'planner' ? (level ?? 0) + 1 : 0;
    const who = refusalWho(startLevel, (await epicsAbove(this.runs, run)).length, await this.holds.ofBacklog(run));
    const log = await this.visits.exchangeLog([decision.statId]);
    const [last] = log.rows.filter((row) => row.kind !== 'helper' && log.withText.has(row.id)).slice(-1);
    const answer = last ? ((await this.callTexts.textsOf([last.id])).get(last.id)?.response ?? '') : '';
    return {
      message: refusalLine(decision.visit, who),
      question: refusalQuestion(step, decision.visit, answer, decision.answerErrors),
      startLevel,
    };
  }

  /** Writes the row of a step's visit the door admitted. */
  private async noteVisit(
    run: RunEntity,
    step: StepName,
    attemptId: string,
    options: StepOptions,
    start: Pick<AdmittedStart, 'digest' | 'reason' | 'rerunUnfinished'>,
  ): Promise<void> {
    const by = options.startBy ?? 'person';
    await this.starts.note({
      runId: run.id,
      step,
      attemptId,
      startedBy: by,
      level: by === 'planner' ? (options.level ?? null) : null,
      inputDigest: start.digest,
      startReason: start.reason,
      rerunUnfinished: start.rerunUnfinished,
      outside: false,
      statId: null,
      createdAt: this.clock.iso(),
    });
  }

  /** Whether a person stopped the run. The run is read again, so a copy from before the Stop does not count. */
  async stopped(run: Pick<RunEntity, 'key'>): Promise<boolean> {
    const stored = await this.runs.findRun(run.key);
    return !!stored && storedState(stored).state === 'stopped';
  }

  private worktreesOf(run: Pick<RunEntity, 'key'>): string {
    return join(root(this.config), 'worktrees', run.key);
  }

  /** The digest of the input the step would start on, or null when the run has no worktrees to read the heads of. */
  private async inputOf(run: RunEntity, step: StepName, options: StepOptions): Promise<string | null> {
    const worktrees = this.worktreesOf(run);
    if (!run.targetPath && !existsSync(worktrees)) return null;
    return readVisitInput({ documents: this.documents, worktrees }, run, step, options.prompt ?? '');
  }
}
