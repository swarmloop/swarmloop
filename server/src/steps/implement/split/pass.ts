import { storedState } from '../../../history/run-state';
import type { RunEntity } from '../../../history/entities';
import type { Clock } from '../../../core/clock';
import type { DocumentRepository } from '../../../history/documents/document.repository';
import type { FlowRepository } from '../../../history/documents/flow.repository';
import type { VisitRepository } from '../../../history/visits/visit.repository';
import type { RunRepository } from '../../../history/runs/run.repository';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import {
  readyTasks,
  settled,
  runWaitNote,
  waitNote,
  withStatuses,
  type Subtask,
} from '../../../contract/steps/subtask';
import type { EpicPlaces } from '../../shared/epics/epic-places';
import { openQuestions } from '../../shared/questions/answers';
import { askPerson, partsOfOpen, type PersonHeld } from '../../shared/questions/person-questions';
import { askerOf, withoutPartQuestions, type StoredQuestion } from '../../shared/questions/question-parts';
import { changeCopies } from '../../shared/questions/epic-copies';
import type { QuestionHolds } from '../../shared/questions/question-holds';
import type { OwnEdits, SubtaskOps } from '../../shared/subtasks/subtask-ops';
import { refusedRoute } from '../../shared/agent-start/start-refused';
import { questionTask, withoutSkipped } from '../../shared/subtasks/subtask-question-line';
import { skippedByEpic } from '../../shared/subtasks/subtask-skip-reason';
import { mergedOf, moveNote, neverLaunched, neverStarted, taskStatusOf } from '../../shared/subtasks/subtask-status';
import type { StepContext } from '../../step-core';
import type { StepResult } from '../../contract/step-contract';
import { ARTIFACTS } from '../../contract/artifacts';
import { handOver, settledView } from './handover';
import { followKeep } from './keep-follow';
import type { MergeLook } from '../conflicts/merge-look';
import type { SplitMerge } from './merge';
import { REBASED_PREFIX } from './rebase';
import type { SplitNeeds } from './needs';
import { SplitQuestions } from './questions';
import type { RepositoryDocs } from '../../shared/subtasks/repository-docs';
import { SplitRoute } from './route';
import type { InboxPass, StarterInbox } from '../asking/starter-inbox';
import { gapOf, gapReturn, takeGap } from '../returns/review-gaps';
import { closeDropped } from './dropped';

export const NO_CI_NOTE = 'no CI on the feature branch';

/** The tasks `next` reads skipped that `stored` did not. */
function newlySkipped(stored: Subtask[], next: Subtask[]): Subtask[] {
  return next.filter(
    (task) => task.status === 'skipped' && stored.find((item) => item.id === task.id)?.status !== 'skipped',
  );
}

/** The list `next` with each stored task it no longer holds added as skipped, so no line of a dropped task is written back. */
function withDropped(stored: Subtask[], next: Subtask[]): Subtask[] {
  const gone = stored.filter((task) => !next.some((item) => item.id === task.id));
  return [...next, ...gone.map((task): Subtask => ({ ...task, status: 'skipped' }))];
}

/** The output of an artifact whose value a pass changed from the stored one; none when it did not change. */
function changedOutput(
  artifact: StepResult['outputs'][number]['artifact'],
  value: StepResult['outputs'][number]['value'],
  stored: StepResult['outputs'][number]['value'],
): StepResult['outputs'] {
  return JSON.stringify(value) === JSON.stringify(stored) ? [] : [{ artifact, value }];
}

/** What a pass says of a conflict of the own edits that waits in the worktree while a task is open. */
function ownConflictNote(own: OwnEdits): string | null {
  return own.conflict ? `${own.conflict}; the implement agent resolves it once every task is settled` : null;
}

/** What one pass over the task graph reads and writes through. */
interface SplitPassDeps {
  subtasks: SubtaskOps;
  merges: SplitMerge;
  needs: SplitNeeds;
  inbox: StarterInbox;
  documents: DocumentRepository;
  look: MergeLook;
  docs: RepositoryDocs;
  clock: Clock;
  places: EpicPlaces;
  flows: FlowRepository;
  visits: VisitRepository;
  runs: RunRepository;
  holds: QuestionHolds;
  chat?: PlanChatStore;
}

/** One scheduling pass of a split run's implement: answers, merges, starts what is ready and says what the parent waits for. */
export class SplitPass {
  private readonly questions: SplitQuestions;
  private readonly routing: SplitRoute;

  constructor(private readonly deps: SplitPassDeps) {
    this.questions = new SplitQuestions(deps.subtasks);
    this.routing = new SplitRoute(deps);
  }

  async run(subtasks: Subtask[], ctx: StepContext): Promise<StepResult> {
    const { run, startedAt } = ctx.opened;
    // The part lines the step read for this start, so the pass reads none of them again.
    const lines = ctx.options.subtaskLines ?? (await this.deps.runs.childLines(run));
    // Every task settled: the agent resolves a conflict of the parent's own edits, so it is parked for the agent.
    const view = await settledView(this.deps.subtasks, run, withStatuses(subtasks));
    const own = await this.deps.subtasks.commitOwnEdits(run, view !== null);
    if (own.conflict && view) {
      await this.closeSkipped(run, newlySkipped(withStatuses(subtasks), view));
      await closeDropped(this.deps, run, view, await this.deps.runs.runsOfLines(lines));
      return handOver(ctx, view, { ...own, conflict: own.conflict }, subtasks);
    }
    const stored = withStatuses(subtasks);
    // A task the list reads skipped may still hold open questions, its epic's copy among them: the one skip closes them.
    await this.closeSkipped(
      run,
      stored.filter((task) => task.status === 'skipped'),
    );
    const before = JSON.stringify(stored);
    const read = (await ctx.reread(ARTIFACTS.contract)) ?? '';
    const asked = (await ctx.reread(ARTIFACTS.subtaskQuestions)) ?? '';
    const answers = (await ctx.reread(ARTIFACTS.answers)) ?? '';
    const delivered = await this.questions.deliver(run, read, asked, answers, startedAt, stored);
    const held = this.questions.pending(delivered.body, answers);
    const answered = await this.deps.inbox.take(ctx, stored, delivered.contract, held, lines);
    const gapped = await this.gaps(ctx, answered);
    const needed = await this.deps.needs.run(ctx.opened, gapped.tasks, gapped.contract, held);
    const followed = await this.refresh(run, needed.tasks);
    const { tasks: merged, refusal, unfetched, unmoved: mergeNote } = await this.deps.merges.run(run, followed.tasks);
    // A conflict of the own edits waits in the worktree, uncommitted, while a task is open: the pass goes on as with none.
    const unmoved = [followed.unmoved, mergeNote, ownConflictNote(own)].filter(Boolean).join('; ') || null;
    const { stored: planRead } = gapped;
    // The ids that ended by this pass too: a part whose task the answers dropped is closed below, and its id is not reused.
    const looked = await this.deps.look.run(ctx, merged, needed.contract, {
      requirements: gapped.requirements,
      keep: gapped.keep,
      mechanisms: planRead.mechanisms,
      spent: gapped.spent,
    });
    // A refused look holds the dependents back: they start after the planner has seen the merge.
    const starting = looked.refused ? await this.hold(run, looked.tasks) : await this.start(run, looked.tasks);
    const tasks = await this.explain(run, starting.tasks, starting.held);
    await this.closeSkipped(run, newlySkipped(stored, tasks));
    const listed = withDropped(stored, tasks);
    const carried = withoutSkipped(openQuestions(delivered.body, []), listed);
    const asks = [...gapped.asks, ...needed.asks].filter((ask) => withoutSkipped([ask.question], listed).length > 0);
    const storedParts = (await ctx.reread(ARTIFACTS.questionParts)) ?? [];
    const placed = await this.person(
      run,
      asks,
      {
        lines: carried,
        parts: partsOfOpen(storedParts, carried),
        answered: (await ctx.reread(ARTIFACTS.answeredQuestions)) ?? [],
      },
      { contract: looked.contract, at: startedAt },
    );
    // The sweep's rows are read after the person's asks, so a part the pass answered or re-waited is read as it now stands.
    const partRuns = await this.deps.runs.runsOfLines(lines);
    await closeDropped(this.deps, run, tasks, partRuns);
    const copies = await this.writeCopies(run, {
      asked,
      carried,
      placed,
      ids: answered.ids,
      partRuns,
    });
    // Only the epic's own questions stop its pass: a part's question holds the part that asked.
    const ownOpen = withoutPartQuestions(copies.lines, copies.parts, askerOf(run, run.currentStep));
    const taken =
      gapped.taken === null ? [] : [{ artifact: ARTIFACTS.starterTaken, value: JSON.stringify(gapped.taken) }];
    const kept = followKeep(stored, tasks, looked.keep, planRead.keep);
    await this.deps.subtasks.recordRevisions(run, kept.changes, startedAt);
    const outputs: StepResult['outputs'] = [
      ...(JSON.stringify(tasks) === before ? [] : [{ artifact: ARTIFACTS.subtasks, value: tasks }]),
      ...changedOutput(ARTIFACTS.requirementList, looked.requirements, planRead.requirements),
      ...kept.outputs,
      ...changedOutput(ARTIFACTS.contract, placed.contract, read),
      ...(looked.looks === null ? [] : [{ artifact: ARTIFACTS.mergeLook, value: looked.looks }]),
      ...taken,
    ];
    // The last task merged in this pass: the conflict is parked now, so the epic goes to implement and not to checks.
    const parked = await this.parkOwnEdits(
      ctx,
      { own, ready: !looked.refused && ownOpen.length === 0 },
      tasks,
      subtasks,
      outputs,
    );
    if (parked) return parked;
    const result = looked.refused
      ? { route: refusedRoute(looked.refused), summary: `${startedAt} ${looked.refused.message}`, outputs }
      : await this.routing.route(ctx, tasks, ownOpen, outputs, { refusal, unfetched });
    return this.noted(result, unmoved, own.committed);
  }

  /**
   * The lines the pass put among the epic's questions and the lines it dropped, written through the one writer of the
   * copies, so a line another writer added meanwhile stays. A put line whose part is among `partRuns` is recorded on it
   * with the ids of its asks and who holds it.
   */
  private async writeCopies(
    run: RunEntity,
    read: {
      asked: string;
      carried: string[];
      placed: PersonHeld & { contract: string };
      ids: ReadonlyMap<string, string[]>;
      partRuns: RunEntity[];
    },
  ): Promise<{ lines: string[]; parts: StoredQuestion[] }> {
    const { placed, partRuns } = read;
    const put = placed.lines.filter((line) => !read.carried.includes(line));
    const dropped = openQuestions(read.asked, []).filter((line) => !placed.lines.includes(line));
    if (put.length === 0 && dropped.length === 0) return { lines: placed.lines, parts: placed.parts };
    const ofBacklog = put.length > 0 ? await this.deps.holds.ofBacklog(run) : false;
    const holder = ofBacklog ? 'backlog' : 'person';
    // A question asked in this pass holds the part that asked now, before its copy is stored: a pass that ends early asks again.
    await this.deps.subtasks.holdAsked(
      run,
      put.flatMap((line) => questionTask(line) ?? []),
      partRuns,
      ofBacklog,
    );
    const partOf = (line: string) => partRuns.find((part) => part.taskId === questionTask(line));
    return changeCopies(this.deps.documents, run, {
      // The decisions handed down for the dropped lines are stored first, so a pass that ends early does not lose them.
      ...(dropped.length > 0 ? { contract: placed.contract } : {}),
      put: put.flatMap((line) => {
        const parts = placed.parts.find((item) => item.question === line);
        const part = partOf(line);
        if (!parts) return [];
        return [{ line, parts, ...(part ? { sent: { part, questions: read.ids.get(line) ?? [], holder } } : {}) }];
      }),
      drop: {
        lines: dropped,
        parts: partRuns.filter((part) => dropped.some((line) => questionTask(line) === part.taskId)),
      },
    });
  }

  /**
   * Puts each ask to the person through the one writer. An ask the person answered before is not put: its answer goes
   * down to its task in this pass, as a decision in the contract.
   */
  private async person(
    parent: RunEntity,
    asks: StoredQuestion[],
    start: PersonHeld,
    pass: { contract: string; at: string },
  ): Promise<PersonHeld & { contract: string }> {
    let held = start;
    let contract = pass.contract;
    for (const ask of asks) {
      const result = askPerson(held, ask);
      if (result.kind === 'asked') {
        held = { ...held, lines: result.lines, parts: result.parts };
        continue;
      }
      const taskId = (ask.parts.asker ?? '').replace(/^subtask:/, '');
      contract = await this.questions.handDown(parent, taskId, result.answer, pass.at, contract);
    }
    return { ...held, contract };
  }

  /**
   * A conflict of the own edits that waited while a task was open, and every task settled in this pass: the edits are
   * committed again with the conflict parked and handed to implement. Null when there is nothing to park or they now go on cleanly.
   */
  private async parkOwnEdits(
    ctx: StepContext,
    waiting: { own: OwnEdits; ready: boolean },
    tasks: Subtask[],
    stored: Subtask[],
    outputs: StepResult['outputs'],
  ): Promise<StepResult | null> {
    if (!waiting.own.conflict || !waiting.ready || !tasks.every(settled)) return null;
    const own = await this.deps.subtasks.commitOwnEdits(ctx.opened.run, true);
    if (!own.conflict) return null;
    const handed = handOver(ctx, tasks, { ...own, conflict: own.conflict }, stored);
    return { ...handed, outputs: [...outputs.filter((out) => out.artifact !== ARTIFACTS.subtasks), ...handed.outputs] };
  }

  /** The note of a worktree that kept its commits and the paths the own edits committed go into the summary. */
  private noted(result: StepResult, unmoved: string | null, committed: string | null): StepResult {
    const noted = unmoved ? this.routing.withUnmoved(result, unmoved) : result;
    return committed ? { ...noted, summary: `${noted.summary}; ${committed}` } : noted;
  }

  /** The run of each of these skipped tasks is closed with the epic's reason. A run already skipped only has its questions closed. */
  private async closeSkipped(parent: RunEntity, skipped: Subtask[]): Promise<void> {
    for (const task of skipped) {
      const child = await this.deps.subtasks.find(parent, task.id);
      if (child) await this.deps.subtasks.closeSkipped(parent, child, skippedByEpic(task.note));
    }
  }

  /**
   * Once every task is settled, a final review that marks requirements partial or missing becomes a task of the list,
   * and the review is taken, so the parent's own implement does not get it.
   */
  private async gaps(ctx: StepContext, answered: InboxPass): Promise<InboxPass> {
    const { run, startedAt } = ctx.opened;
    const stored = answered.taken ?? (JSON.parse((await ctx.reread(ARTIFACTS.starterTaken)) || '[]') as string[]);
    const gap = answered.tasks.every(settled)
      ? await gapOf(this.deps.documents, this.deps.subtasks, run, answered.tasks, stored)
      : null;
    if (!gap) return answered;
    const gapped = takeGap(
      {
        contract: answered.contract,
        tasks: answered.tasks,
        requirements: answered.requirements,
        keep: answered.keep,
        docs: await this.deps.docs.ofRun(run.key),
        spent: answered.spent,
      },
      gap,
      stored,
      startedAt,
    );
    await this.deps.subtasks.recordRevisions(run, gapped.changes, startedAt);
    return {
      ...answered,
      contract: gapped.contract,
      tasks: gapped.tasks,
      asks: [...answered.asks, ...gapped.asks],
      taken: [...stored, gap.key, await gapReturn(this.deps.documents, run.id, gap), ...gapped.noted],
    };
  }

  /** Every task has a run, and its status follows that run. A settled task keeps the status it has. */
  private async refresh(parent: RunEntity, tasks: Subtask[]): Promise<{ tasks: Subtask[]; unmoved: string | null }> {
    const refreshed: Subtask[] = [];
    let taken = false;
    for (const task of tasks) {
      const followed = settled(task) ? task : await this.follow(parent, task);
      // A task an earlier pass merged and recorded never reaches the merge queue, so the worktree of the parent follows here.
      taken ||= !settled(task) && followed.status === 'merged';
      refreshed.push(followed);
    }
    return { tasks: refreshed, unmoved: taken ? await this.deps.subtasks.fastForward(parent) : null };
  }

  private async follow(parent: RunEntity, seen: Subtask): Promise<Subtask> {
    const child = await this.deps.subtasks.open(parent, seen);
    // A part whose run never started is a new start: it waits for a place like a ready part.
    const task: Subtask = (await this.unlaunched(seen, child)) ? { ...seen, status: 'waiting' } : seen;
    const { state, reason } = storedState(child);
    if (state === 'stopped') {
      // A Stop of the parent stopped this run. Resume goes on where it stopped.
      await this.deps.subtasks.resume(child);
    }
    // A run whose move has not run is not read: its worktrees and its state are those before the move.
    const move = await this.deps.subtasks.moveOf(child);
    const moving = move?.kind === 'moving';
    const delivered = !moving && child.status === 'done' ? await this.deps.subtasks.deliveredNote(child) : null;
    if (delivered) return { ...task, status: 'skipped', note: delivered };
    const status = taskStatusOf(task, child, move);
    if (status === 'merged') return { ...task, status, merged: mergedOf(child), note: undefined };
    if (move) return { ...task, status, note: moveNote(move) };
    const waits = status === 'running' ? runWaitNote(task, { state, stateReason: reason }) : undefined;
    if (waits) return { ...task, status, note: waits };
    // A blocked part says its one why: the child's own stored reason, never a note of an earlier pass.
    if (status === 'blocked') return { ...task, status, note: reason?.message };
    const rebased = status !== 'green' && task.note?.startsWith(REBASED_PREFIX) ? task.note : undefined;
    const note = status === 'green' && (await this.deps.subtasks.withoutCi(child)) ? NO_CI_NOTE : rebased;
    return { ...task, status, note };
  }

  /**
   * A task marked running whose run never started and has no start on its way, as when a replay removed its run and
   * `open` made a new one, or when its start ended before its first claim. A part that is held is sent by its own pass.
   */
  private async unlaunched(task: Subtask, child: RunEntity): Promise<boolean> {
    if (task.status !== 'running' || !neverStarted(child, false)) return false;
    const visited = (await this.deps.visits.latestVisits([child.id])).has(child.id);
    return neverLaunched(child, visited) && !(await this.deps.subtasks.held(child));
  }

  /**
   * Starts the ready parts, in plan order, that the place keeper grants, and gives back the places it did not use. A part
   * that waits for a sibling holds no place. `held` is the places held on the server, for the words of a part that waits.
   */
  private async start(parent: RunEntity, tasks: Subtask[]): Promise<{ tasks: Subtask[]; held: number }> {
    const ready = readyTasks(tasks, Infinity);
    const grant = await this.deps.places.take(parent, ready);
    const started = ready.slice(0, grant.places).map((task) => task.id);
    try {
      for (const task of tasks.filter((item) => started.includes(item.id))) {
        await this.deps.subtasks.launch(parent, task);
      }
    } finally {
      await this.deps.places.release(parent, grant.places);
    }
    const running = tasks.map((task): Subtask =>
      started.includes(task.id) ? { ...task, status: 'running', note: undefined } : task,
    );
    return { tasks: running, held: grant.held };
  }

  /** A refused look holds the parts back: the keeper's line forgets this epic's parts, and the pass starts none. */
  private async hold(parent: RunEntity, tasks: Subtask[]): Promise<{ tasks: Subtask[]; held: number }> {
    return { tasks, held: (await this.deps.places.take(parent, [])).held };
  }

  /** What a waiting task waits for, on the task and on its run. */
  private async explain(parent: RunEntity, tasks: Subtask[], held: number): Promise<Subtask[]> {
    const explained: Subtask[] = [];
    for (const task of tasks) {
      if (task.status !== 'waiting') {
        explained.push(task);
        continue;
      }
      const note = waitNote(task, tasks, held);
      const child = await this.deps.subtasks.find(parent, task.id);
      if (child) await this.deps.subtasks.waitFor(child, note);
      explained.push({ ...task, note });
    }
    return explained;
  }
}
