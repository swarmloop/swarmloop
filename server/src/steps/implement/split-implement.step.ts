import { Injectable, Optional } from '@nestjs/common';
import { SUBTASK_WAIT_CODES } from '../../contract/reasons/error-codes';
import { storedState } from '../../history/run-state';
import type { RunEntity } from '../../history/entities';
import { fingerprintOf } from '../../history/runs/subtasks/fingerprint';
import { readyTasks, runWaitNote, settled, withStatuses, type Subtask } from '../../contract/steps/subtask';
import type { StepName } from '../../contract/steps/steps';
import { EpicPlaces } from '../shared/epics/epic-places';
import { SubtaskOps } from '../shared/subtasks/subtask-ops';
import { moveNote, neverLaunched, taskStatusOf } from '../shared/subtasks/subtask-status';
import { PlanConversation } from '../shared/planning/plan-conversation';
import { MergeMarks } from '../shared/publishing/merge-marks';
import { MergeLook } from './conflicts/merge-look';
import { REBASED_PREFIX } from './split/rebase';
import { SplitMerge } from './split/merge';
import { implementRunner } from './split/or-fix';
import { SplitNeeds } from './split/needs';
import { SplitPass } from './split/pass';
import { copyAnswered } from './split/questions';
import type { CopyDocs } from '../../core/errors/pipeline-result';
import { StarterInbox } from './asking/starter-inbox';
import { earliestRetry } from './split/subtask-retry';
import { BaseStep } from '../base-step';
import { StepContext } from '../step-core';
import { ARTIFACTS } from '../contract/artifacts';
import type { InputSpec, StepInput, StepResult } from '../contract/step-contract';
import type { PipelineResult, StepOptions } from '../../core/errors/pipeline-result';
import type { StepSnapshot } from '../step';
import { StepKernel } from '../step-kernel';
import { RepositoryDocs } from '../shared/subtasks/repository-docs';
import { QuestionHolds } from '../shared/questions/question-holds';
import { RepositoryAccess } from '../shared/git-work/repository-access';

const INPUTS = {
  subtasks: { artifact: ARTIFACTS.subtasks, need: 'run' },
} as const satisfies InputSpec;

/**
 * Implement of a split run: a server step, no agent. A pass does what is due and ends with the parent waiting, so
 * it never holds the run. It starts again when a subtask changes status or on the reconciler timer. A pass is
 * idempotent and the only place that decides what happens next. It takes what the subtasks report and answers one
 * question of a subtask first: the answer is a decision in the `contract`, and its actions change the task list. A pass with nothing new opens no step: it adds no visit and no attempt.
 */
@Injectable()
export class SplitImplementStep extends BaseStep<typeof INPUTS> {
  readonly name: StepName = 'implement';
  readonly inputs = INPUTS;
  readonly outputs = [
    ARTIFACTS.subtasks,
    ARTIFACTS.implementation,
    ARTIFACTS.implementationResult,
    ARTIFACTS.rebaseConflict,
    ARTIFACTS.contract,
    ARTIFACTS.keep,
    ARTIFACTS.requirementList,
    ARTIFACTS.subtaskQuestions,
    ARTIFACTS.questionParts,
    ARTIFACTS.starterTaken,
    ARTIFACTS.plannerChanges,
    ARTIFACTS.mergeLook,
  ];

  private readonly needs: SplitNeeds;
  private readonly inbox: StarterInbox;
  private readonly look: MergeLook;
  private readonly pass: SplitPass;

  constructor(
    kernel: StepKernel,
    private readonly subtasks: SubtaskOps,
    merges: SplitMerge,
    docs: RepositoryDocs,
    private readonly places: EpicPlaces,
    private readonly access: RepositoryAccess,
    holds: QuestionHolds,
    @Optional() conversation?: PlanConversation,
  ) {
    super(kernel);
    this.needs = new SplitNeeds(subtasks);
    this.inbox = new StarterInbox({ subtasks, reader: this.reader, docs, chat: conversation?.chat });
    this.look = new MergeLook({
      subtasks,
      reader: this.reader,
      marks: new MergeMarks(this.documents),
      docs,
      access,
      config: this.config,
      conversation,
    });
    this.pass = new SplitPass({
      subtasks,
      merges,
      needs: this.needs,
      inbox: this.inbox,
      documents: this.documents,
      look: this.look,
      docs,
      clock: this.clock,
      places,
      flows: this.flows,
      visits: this.visits,
      runs: this.runs,
      holds,
      chat: conversation?.chat,
    });
  }

  override async execute(key: string, options: StepOptions = {}, snapshot?: StepSnapshot): Promise<PipelineResult> {
    const parent = await this.runs.findRun(key);
    // The one read of the epic's subtask lines for this start: the fingerprint and the pass both take them from here.
    const lines = parent ? await this.runs.childLines(parent) : null;
    const read: CopyDocs = {};
    if (parent && lines && (await this.quiet(parent, read))) {
      await this.runs.recordSubtaskFingerprint(parent, fingerprintOf(lines));
      return { exitCode: 0, message: `${key} has nothing new` };
    }
    // Taken before the pass reads the subtasks: a subtask that changes during the pass, whose resume is a no-op,
    // still differs from it, so the timer starts the pass that sees it.
    const seen = lines ? fingerprintOf(lines) : null;
    const result = await super.execute(
      key,
      { ...options, runner: 'split', subtaskLines: lines ?? undefined, copyDocs: read },
      snapshot,
    );
    if (parent && seen !== null) await this.runs.recordSubtaskFingerprint(parent, seen);
    return result;
  }

  /** True when a pass would merge, start, answer, finish and write nothing: the parent waits and every open task is as it was. */
  private async quiet(parent: RunEntity, read: CopyDocs): Promise<boolean> {
    const code = storedState(parent).reason?.code ?? '';
    if (parent.status !== 'waiting' || !SUBTASK_WAIT_CODES.some((wait) => wait === code)) return false;
    const tasks = withStatuses((await this.reader.reread(parent.key, ARTIFACTS.subtasks)) ?? []);
    if (tasks.every(settled) || (await this.needs.pending(parent, tasks))) return false;
    if (await this.inbox.pending(parent, tasks)) return false;
    if (await this.look.pending(parent, tasks)) return false;
    if (await this.answerWaits(parent, read)) return false;
    const children: RunEntity[] = [];
    for (const task of tasks.filter((item) => !settled(item))) {
      const child = await this.subtasks.find(parent, task.id);
      if (!child) return false;
      children.push(child);
      if (await this.needsPass(task, child)) return false;
    }
    if (earliestRetry(children) !== (storedState(parent).reason?.retryAt ?? null)) return false;
    return this.nothingToStart(parent, tasks);
  }

  /** True when an open copy of a part's question has a stored answer a pass hands down; what it read is kept for the pass. */
  private async answerWaits(parent: RunEntity, read: CopyDocs): Promise<boolean> {
    read.asked = (await this.reader.reread(parent.key, ARTIFACTS.subtaskQuestions)) ?? '';
    if (!read.asked.trim()) return false;
    read.answers = (await this.reader.reread(parent.key, ARTIFACTS.answers)) ?? '';
    return copyAnswered(read.asked, read.answers);
  }

  /**
   * True when no ready part has a place to start in. With no ready part the places kept for this epic are given back;
   * with ready parts and no kept or free place the pass would only wait, once its parts stand in the line, where a
   * later hand-out keeps a place for the epic and wakes it. An epic outside the line takes its turn in this pass.
   */
  private async nothingToStart(parent: RunEntity, tasks: Subtask[]): Promise<boolean> {
    const available = this.places.available(parent);
    if (readyTasks(tasks, Infinity).length === 0) {
      await this.places.release(parent, available);
      return true;
    }
    return available === 0 && this.places.standing(parent);
  }

  /** True when the task's run has a change, an ask, a green end, a held start or a send that only a pass takes up. */
  private async needsPass(task: Subtask, child: RunEntity): Promise<boolean> {
    if ((await this.changed(task, child)) || task.status === 'green' || (await this.subtasks.asking(child)))
      return true;
    // A start the door refused as held waits for a pass to send it again.
    if (await this.subtasks.held(child)) return true;
    // A part handed back before its first claim waits for a pass to send it again.
    return task.status === 'running' && (await this.handedBack(child));
  }

  /** True when the part's run has never started and no start of it is on its way. */
  private async handedBack(child: RunEntity): Promise<boolean> {
    if (!neverLaunched(child, false)) return false;
    return neverLaunched(child, (await this.visits.latestVisits([child.id])).has(child.id));
  }

  /** A task whose run stopped, whose status moved, whose move changed its note, or whose running run waits with another text than the task carries. */
  private async changed(task: Subtask, child: RunEntity): Promise<boolean> {
    const { state, reason } = storedState(child);
    const move = await this.subtasks.moveOf(child);
    const status = taskStatusOf(task, child, move);
    if (state === 'stopped' || status !== task.status) return true;
    if (move) return moveNote(move) !== task.note;
    if (status !== 'running') return false;
    const carried = task.note?.startsWith(REBASED_PREFIX) ? undefined : task.note;
    return runWaitNote(task, { state, stateReason: reason }) !== carried;
  }

  /** Who runs the implement of the run now: the agent, or this server pass. */
  runner(run: RunEntity | null): Promise<'agent' | 'split'> {
    return implementRunner(this.reader, this.documents, this.subtasks, run);
  }

  protected async work(input: StepInput<typeof INPUTS>, ctx: StepContext): Promise<StepResult> {
    return this.pass.run(input.subtasks, ctx);
  }
}
