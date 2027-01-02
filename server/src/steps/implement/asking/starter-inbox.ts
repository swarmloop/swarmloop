import type { RunEntity } from '../../../history/entities';
import { settled, type Subtask } from '../../../contract/steps/subtask';
import type { StarterAnswerResult } from '../../../agent-result/definitions/starter/answer';
import type { OutOfScope, StarterDecision } from '../../../agent-result/definitions/starter/fields';
import { withDecision } from '../../shared/visits/handoff';
import { openQuestions } from '../../shared/questions/answers';
import type { StoredQuestion } from '../../shared/questions/question-parts';
import { implementStart } from '../../shared/prompts/look-start';
import { isEscalated, type Escalated, type SubtaskOps } from '../../shared/subtasks/subtask-ops';
import type { StepContext } from '../../step-core';
import type { InputReader } from '../../contract/input-reader';
import { ARTIFACTS } from '../../contract/artifacts';
import type { RepositoryDocs } from '../../shared/subtasks/repository-docs';
import type { PlanChatStore } from '../../../history/backlog/plan-chat.store';
import { applyStarterAnswer, type StarterState } from './starter-actions';
import { readEpicPlan, readPlannerChanges, type EpicPlan } from './epic-plan';
import { untaken, withPending } from './planner-changes';
import { askedQuestion } from '../split/questions';
import { endedTaskIds, type PartLine } from '../../shared/subtasks/subtask-status';

/** One attempt's report of a subtask, as `starter_report` stores it. */
interface Report {
  key: string;
  decisions: StarterDecision[];
  outOfScope: OutOfScope[];
}

/**
 * What the inbox leaves of a pass: the contract, tasks, requirements and kept capabilities as they are now, the asks for
 * the person, and the reports and planner changes taken. `stored` is the plan documents as the pass read them.
 */
export interface InboxPass extends EpicPlan {
  contract: string;
  tasks: Subtask[];
  /** The ended task ids: the parts that ended as the pass read them, and the ids the answers of this pass dropped. */
  spent: readonly string[];
  asks: StoredQuestion[];
  /** The ids of the part's own asks each ask stands for, by the ask's line; an ask with no entry lists none. */
  ids: ReadonlyMap<string, string[]>;
  /** The reports and changes taken so far, or null when this pass took none. */
  taken: string[] | null;
  stored: EpicPlan;
}

/** What the answers of the planner act on: the contract, the task list and the plan documents. */
type InboxState = Omit<InboxPass, 'asks' | 'ids' | 'taken' | 'stored'>;

/** What one pass over the subtasks reads from them. */
interface StarterInboxDeps {
  subtasks: SubtaskOps;
  reader: InputReader;
  docs: RepositoryDocs;
  /** The epic's planner chat, where a change that was not made says so. */
  chat?: Pick<PlanChatStore, 'appendEntry'>;
}

/**
 * What the parent takes from its subtasks in a pass. The decisions they report go into the contract, each once and
 * without asking anyone. The planner of the parent is asked the questions of the first subtask that waits, one per pass:
 * its decision goes to the subtask, and its actions change the contract and the task list. When the planner gives no
 * usable answer, the question goes to the person who started the run.
 */
export class StarterInbox {
  constructor(private readonly deps: StarterInboxDeps) {}

  /** `parts` are the epic's part lines as the pass read them: an added task may not take the id of one that has ended. */
  async take(
    ctx: StepContext,
    tasks: Subtask[],
    contract: string,
    waiting: string[],
    parts: readonly PartLine[] = [],
  ): Promise<InboxPass> {
    const { run, startedAt } = ctx.opened;
    const reported = await this.reports(run, tasks, contract, startedAt);
    const stored = await readEpicPlan(this.deps.reader, run.key);
    const spent = endedTaskIds(parts, tasks);
    const changed = await this.changes(ctx, { tasks, contract: reported.contract, ...stored, spent }, reported.stored);
    const answered = await this.answer(ctx, changed.state, waiting);
    const keys = [...(reported.taken ?? reported.stored), ...changed.keys];
    return { ...answered, stored, taken: keys.length === reported.stored.length ? null : keys };
  }

  /** True when an open subtask reported something, or the planner stored a change, that no pass took yet, so a pass has to run. */
  async pending(parent: RunEntity, tasks: Subtask[]): Promise<boolean> {
    const reported = await this.reports(parent, tasks, '', '');
    if (reported.taken !== null) return true;
    return untaken(await readPlannerChanges(this.deps.reader, parent.key), reported.stored).length > 0;
  }

  /**
   * The changes the planner stored outside the pass, taken in order before any question is answered: each is checked
   * against the tasks its earlier changes left, recorded as a plan revision with its source, and its key joins the
   * taken list. A change that is refused says so in one line of the planner's chat, and only its decision is applied.
   */
  private async changes(
    ctx: StepContext,
    state: InboxState,
    taken: string[],
  ): Promise<{ state: InboxState; keys: string[] }> {
    const { run, startedAt } = ctx.opened;
    const pending = untaken(await readPlannerChanges(this.deps.reader, run.key), taken);
    if (pending.length === 0) return { state, keys: [] };
    const start = { ...state, asker: 'planner', docs: await this.deps.docs.ofRun(run.key) };
    const folded = withPending(start, pending, taken, startedAt);
    for (const { change, applied } of folded.taken) {
      await this.deps.subtasks.recordRevisions(run, applied.changes, startedAt);
      if (applied.errors.length === 0) continue;
      await this.deps.chat?.appendEntry(run.key, {
        key: `planner-change-refused-${change.key}`,
        role: 'planner',
        kind: 'info',
        state: 'taken',
        at: startedAt,
        text: `${change.source}: the change was not made: ${applied.errors.join('; ')}`,
      });
    }
    const { contract, tasks, requirements, keep, mechanisms } = folded.state;
    return {
      state: { contract, tasks, requirements, keep, mechanisms, spent: folded.state.spent },
      keys: folded.taken.map((item) => item.change.key),
    };
  }

  /** The decisions the open subtasks reported, written to the contract with the time of the pass, each report once. */
  private async reports(
    parent: RunEntity,
    tasks: Subtask[],
    contract: string,
    at: string,
  ): Promise<{ contract: string; taken: string[] | null; stored: string[] }> {
    const stored = JSON.parse((await this.deps.reader.reread(parent.key, ARTIFACTS.starterTaken)) || '[]') as string[];
    const taken = [...stored];
    let current = contract;
    for (const task of tasks.filter((item) => !settled(item))) {
      const child = await this.deps.subtasks.find(parent, task.id);
      if (!child) continue;
      const body = await this.deps.reader.reread(child.key, ARTIFACTS.starterReport);
      for (const report of JSON.parse(body || '[]') as Report[]) {
        const id = `${child.key}/${report.key}`;
        if (taken.includes(id)) continue;
        taken.push(id);
        current = report.decisions.reduce(
          (text, decision) => withDecision(text, task.id, `${decision.item}: ${decision.text}`, at),
          current,
        );
      }
    }
    return { contract: current, taken: taken.length === stored.length ? null : taken, stored };
  }

  /**
   * Asks the planner the questions of the first subtask that waits in research, plan, code review, or with what its
   * implement escalated, one subtask per pass: the next one is asked by the pass its answered run starts. A task that
   * waits for a sibling, or has a question open for the person, is left alone.
   */
  private async answer(
    ctx: StepContext,
    state: InboxState,
    waiting: string[],
  ): Promise<Omit<InboxPass, 'taken' | 'stored'>> {
    const { run, startedAt } = ctx.opened;
    const { tasks } = state;
    const idle = { ...state, asks: [], ids: new Map<string, string[]>() };
    for (const task of tasks.filter((item) => !settled(item) && !waiting.includes(item.id))) {
      const child = await this.deps.subtasks.find(run, task.id);
      if (!child || (await this.deps.subtasks.needsOf(child)).length > 0) continue;
      if (!(await this.deps.subtasks.asking(child))) continue;
      const answer = await this.asked(ctx, child, task, state);
      if (answer === 'held') return idle;
      if (answer === null || isEscalated(answer)) {
        const { ask, ids } = await this.held(child, task, startedAt, answer?.escalate);
        return { ...idle, asks: [ask], ids: new Map([[ask.question, ids]]) };
      }
      const given: StarterState = { ...state, asker: task.id, docs: await this.deps.docs.ofRun(run.key) };
      const applied = applyStarterAnswer(given, answer, startedAt);
      if (applied.errors.length > 0) await this.refusedAnswer(run.key, task.id, applied.errors, startedAt);
      await this.deps.subtasks.recordRevisions(run, applied.changes, startedAt);
      const { contract, requirements, keep, spent } = applied;
      return { ...state, contract, tasks: applied.tasks, requirements, keep, spent, asks: [], ids: idle.ids };
    }
    return idle;
  }

  /**
   * The question the subtask holds for the person who started the run, with the planner's words when it escalated, and
   * the ids of the subtask's own open questions it stands for.
   */
  private async held(
    child: RunEntity,
    task: Subtask,
    at: string,
    words?: string,
  ): Promise<{ ask: StoredQuestion; ids: string[] }> {
    const asked = child.currentStep === 'code-review' ? ARTIFACTS.reviewQuestions : ARTIFACTS.questions;
    const questions = (await this.deps.reader.reread(child.key, asked)) ?? '';
    const ask = askedQuestion(
      task.id,
      questions,
      at,
      words === undefined ? [] : [{ who: 'epic planner', text: words }],
    );
    return { ask, ids: openQuestions(questions, await this.resultsOf(child)) };
  }

  /** The stored research and plan results of a part that waits in one of those steps: they tell its question lines. */
  private async resultsOf(child: RunEntity) {
    if (child.currentStep !== 'research' && child.currentStep !== 'plan') return [];
    const { reader } = this.deps;
    return [
      await reader.reread(child.key, ARTIFACTS.researchResult),
      await reader.reread(child.key, ARTIFACTS.planResult),
    ];
  }

  /** One line of the epic's chat for an answer whose actions were refused: the same line a refused stored change leaves. */
  private async refusedAnswer(runKey: string, taskId: string, errors: string[], at: string): Promise<void> {
    await this.deps.chat?.appendEntry(runKey, {
      key: `planner-change-refused-answer-${taskId}-${at}`,
      role: 'planner',
      kind: 'info',
      state: 'taken',
      at,
      text: `Subtask ${taskId} asked for it: the change was not made: ${errors.join('; ')}`,
    });
  }

  /**
   * The planner's answer for a subtask, or its escalation, or null when it gave none. A subtask that holds a start the
   * door refused is not asked again: `held` says the epic sends that start first.
   */
  private async asked(
    ctx: StepContext,
    child: RunEntity,
    task: Subtask,
    state: InboxState,
  ): Promise<StarterAnswerResult | Escalated | 'held' | null> {
    const { subtasks } = this.deps;
    if (await subtasks.held(child)) return 'held';
    const { contract, ...plan } = state;
    return subtasks.answer(ctx.opened, child, task, contract, plan, implementStart(ctx.options));
  }
}
