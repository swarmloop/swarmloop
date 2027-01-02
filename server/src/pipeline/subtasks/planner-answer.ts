import type { AttachmentRef } from '../../contract/documents/attachments';
import type { AnswerSource, QuestionParts } from '../../contract/api';
import { createHash } from 'node:crypto';
import type { Clock } from '../../core/clock';
import type { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { LookStart } from '../../steps/shared/prompts/look-start';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import type { RunEntity } from '../../history/entities';
import type { Subtask } from '../../contract/steps/subtask';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunRepository } from '../../history/runs/run.repository';
import type { PlanChatLog } from '../../contract/backlog/plan-chat';
import { ERROR_CODES } from '../../contract/reasons/error-codes';
import { keepsWrittenState, writeRunState } from '../../history/run-state';
import { headedAnswer, readAnswerHead } from '../../steps/shared/questions/answers';
import { renderQuestions } from '../../steps/research/record';
import { SUBTASK_ASKING_STEPS } from '../../steps/implement/asking/question';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import { untilScopeHalted } from '../../core/runtime/halt-scope';
import { readWithEarlierAnswer } from '../planner/escalation';
import { storedAsks } from '../lifecycle/stored-research';
import { subtaskAsks } from '../../steps/plan/plan.prompts';
import { starterAnswer, type StarterAnswerResult } from '../../agent-result/definitions/starter/answer';
import {
  applyStarterAnswer,
  decisionErrors,
  type StarterPlan,
  type StarterState,
} from '../../steps/implement/asking/starter-actions';
import { handBackErrors } from '../../steps/shared/visits/hand-back';
import { answerReadOnlyErrors } from '../../steps/shared/planning/answer-checks/plan-errors';
import { needsReason, renderNeeds, type Need } from '../../steps/shared/subtasks/needs';
import { askPerson } from '../../steps/shared/questions/person-questions';
import { changeCopies, settlePart, type SentUp } from '../../steps/shared/questions/epic-copies';
import {
  asksInChat,
  closeAsks,
  handedUp,
  isNamed,
  readAsks,
  refusedAsClosed,
  takesAnswer,
  waitsOnAsks,
  type AskRead,
  type AskTools,
  type OpenAsk,
  type PendingAsks,
} from '../../steps/shared/questions/part-asks';
import { readAnsweredQuestions, type PlannerLine } from '../../steps/shared/questions/question-parts';
import { askedQuestion } from '../../steps/implement/split/questions';
import { isEscalated, type Delivery, type Escalated, type PlannerTurn } from '../../steps/shared/subtasks/subtask-ops';
import type { OpenedStep } from '../../steps/step-run';
import type { CommandService } from '../commands/command.service';
import { reviewAnswerKey } from '../../steps/shared/review-rounds/review-answer-key';
import type { StartGate } from '../commands/start-gate';
import { PartDelivery } from '../merges/part-delivery';

/** What a hand up shows of the question, and what the part sent up with it. */
export type HandUpOptions = Pick<QuestionParts, 'attachments' | 'approval' | 'ask'> & { sent?: SentUp };

/** The part as it stands when an answer is ready: its row and its chat, read once. */
interface PartView {
  row: RunEntity;
  log: PlanChatLog;
}

/** What an answer is for: the part, the asks still open that it names, and the ids it names (none: every open ask). */
interface Target {
  view: PartView;
  open: OpenAsk[];
  /** What the open asks were read from, so closing them reads none of it again. */
  read: AskRead;
  ids?: string[];
}

/**
 * The parent planner's answer to the questions of a subtask: those of its research, plan and code review, which the
 * person's Answer command closes, and what the planner of its implement or implement-improve escalated, which waits
 * in the subtask's own chat for its starter. An answer counts only for the asks it was given for that are still open.
 */
export class SubtaskPlannerAnswer {
  /** The one way a start reaches a part: a start the door refuses as held is stored on the part. */
  readonly deliveries: PartDelivery;

  constructor(
    private readonly documents: DocumentRepository,
    private readonly commands: CommandService,
    private readonly gate: StartGate,
    private readonly conversation: PlanConversation,
    private readonly runs: RunRepository,
  ) {
    this.deliveries = new PartDelivery(documents);
    this.chat = conversation.chat;
    this.clock = conversation.clock;
    this.tools = {
      documents,
      chat: this.chat,
      clock: this.clock,
      stored: (key) => storedAsks(documents, key),
    };
  }

  private readonly chat: PlanChatStore;
  private readonly clock: Clock;
  private readonly tools: AskTools;

  /** The part's chat and asks when it waits on asks that nobody answered, else null; the turn that follows takes them as read. */
  async pending(run: RunEntity): Promise<PendingAsks | null> {
    const log = await this.chat.read(run.key);
    if (!waitsOnAsks(run, log)) return null;
    const read = await readAsks(this.tools, run, log);
    return read.asks.length > 0 ? { log, read } : null;
  }

  async asking(run: RunEntity): Promise<boolean> {
    return (await this.pending(run)) !== null;
  }

  /** The part as it is now: its row and its chat, each read once. */
  private async view(child: RunEntity): Promise<PartView> {
    return { row: (await this.runs.findRun(child.key)) ?? child, log: await this.chat.read(child.key) };
  }

  /** The asks of the part that are still open and that `ids` name; with no ids, every open ask. */
  private async named(view: PartView, ids?: readonly string[]): Promise<{ open: OpenAsk[]; read: AskRead }> {
    const read = await readAsks(this.tools, view.row, view.log);
    return { open: ids ? read.asks.filter((ask) => isNamed(ask, ids)) : read.asks, read };
  }

  /** Which of the ids name an ask of the part that is still open now, read from the row the caller holds and the chat. */
  async openOf(run: RunEntity, ids: string[]): Promise<string[]> {
    const { open } = await this.named({ row: run, log: await this.chat.read(run.key) }, ids);
    return open.flatMap((ask) => ask.ids.filter((id) => ids.includes(id)));
  }

  /**
   * Asks the planner what a subtask asked, and sends the child its decision, or makes it wait for the tasks the answer
   * names. Once the turn is over the part is read again: the decision counts for the asks the turn was about that are
   * still open, and for no other. With none still open nothing is changed and the epic's chat says so. Null, with
   * nothing sent, when the planner gave no usable answer. An escalation is handed up with the open questions the subtask
   * holds, as no usable answer is, and returned: nothing is sent either. `pending` is what the check that this part
   * asks just read of it; without it the part is read here.
   */
  async answer(
    opened: OpenedStep,
    child: RunEntity,
    task: Subtask,
    contract: string,
    plan?: StarterPlan,
    start?: LookStart,
    pending?: PendingAsks,
  ): Promise<PlannerTurn> {
    const log = pending?.log ?? (await this.chat.read(child.key));
    const before = pending?.read ?? (await readAsks(this.tools, child, log));
    const given = await this.askAbout(opened, task, this.readBody(log, before), contract, plan, start);
    const view = await this.view(child);
    const read = await readAsks(this.tools, view.row, view.log);
    const open = read.asks.filter((ask) => before.asks.some((was) => isNamed(was, ask.ids)));
    if (open.length === 0) {
      await this.noteLate(opened, task);
      return 'closed';
    }
    const lines = open.map((ask) => ask.text);
    if (given === null || isEscalated(given)) {
      // The person who started the run is asked next, from the questions still open.
      if (asksInChat(view.row, view.log)) {
        await this.documents.putDocument(view.row, ARTIFACTS.questions.kind, renderQuestions(lines));
      }
      return { given, open: lines, ids: open.flatMap((ask) => ask.ids) };
    }
    const target = { view, open, read, ids: open.flatMap((ask) => ask.ids) };
    if (given.waitFor?.length) await this.waitOn(target, given, plan?.tasks ?? []);
    else await this.reply(target, given);
    return { given, open: lines, ids: target.ids };
  }

  /** One line of the epic's chat for a turn that came too late: the questions it was about were closed meanwhile. */
  private async noteLate(opened: OpenedStep, task: Subtask): Promise<void> {
    await this.chat.appendEntry(opened.run.key, {
      key: `late-${task.id}-${opened.startedAt}`,
      role: 'planner',
      kind: 'info',
      state: 'taken',
      at: this.clock.iso(),
      text: `Subtask ${task.id}: its questions were already closed when the planner answered, so nothing was changed.`,
    });
  }

  /**
   * Puts a question of a task among the questions the parent holds for the person who started the run, as the parent's
   * own pass does for a question its planner could not answer. The person's answer reaches the task through that pass.
   * The lines of the planners that tried follow the question. Gives the answer the person gave before when there is one,
   * and puts nothing.
   */
  async handUp(
    parent: RunEntity,
    taskId: string,
    text: string,
    lines: PlannerLine[],
    options: HandUpOptions = {},
  ): Promise<string | null> {
    const { sent, ...shown } = options;
    const held = {
      lines: [],
      parts: [],
      answered: readAnsweredQuestions(
        (await this.documents.latestBody(parent.key, ARTIFACTS.answeredQuestions.kind)) ?? '',
      ),
    };
    const ask = askedQuestion(taskId, text, this.clock.iso(), lines, shown);
    const result = askPerson(held, ask);
    if (result.kind === 'answered') return result.answer;
    await changeCopies(this.documents, parent, {
      put: [{ line: ask.question, parts: ask, ...(sent ? { sent } : {}) }],
    });
    return null;
  }

  /**
   * The planner's typed decision on a reviewer's finding, as an answer entry of the subtask's own chat that its
   * code-review settles by. The key names the ask document it answers, so a resend writes it once.
   */
  private async recordFinding(child: RunEntity, given: StarterAnswerResult): Promise<void> {
    if (!given.finding || child.currentStep !== 'code-review') return;
    const asked = await this.documents.latestDocument(child.key, ARTIFACTS.reviewQuestions.kind);
    if (!asked) return;
    await this.chat.appendEntry(child.key, {
      key: reviewAnswerKey(asked.id),
      role: 'planner',
      kind: 'answer',
      from: 'code-review',
      finding: given.finding,
      text: given.decision.trim(),
      at: this.clock.iso(),
      state: 'pending',
    });
  }

  /** Delivers the decision of the answer to the child. A start the door refuses as held is stored on the child. */
  private async reply(target: Target, given: StarterAnswerResult): Promise<Delivery> {
    await this.recordFinding(target.view.row, given);
    return this.give(target, given.decision.trim(), 'planner', 'subtask-answer');
  }

  /**
   * The child waits for the tasks of the answer instead of going on: the answer is stored, then its needs and its wait
   * for them, and only then its questions close. So the part never holds a closed question with no wait for the tasks,
   * and the parent's needs path adds the dependencies and starts it again when they are merged.
   */
  private async waitOn(target: Target, given: StarterAnswerResult, tasks: StarterPlan['tasks']): Promise<void> {
    const needs = given.waitFor ?? [];
    await this.close(target, headedAnswer('planner', given.decision.trim()), () =>
      this.holdForTasks(target.view, needs, tasks),
    );
  }

  /** Stores the needs, and the wait for them when the part waits on the question this answer closes. */
  private async holdForTasks(view: PartView, needs: Need[], tasks: StarterPlan['tasks']): Promise<void> {
    const { row, log } = view;
    await this.writeNeeds(row, needs);
    if (row.status !== 'waiting' || handedUp(row, log)) return;
    const reason = { code: ERROR_CODES.SUBTASK_WAITING, message: needsReason(needs, tasks) };
    await this.runs.change(row.key, (stored) => {
      // A stop or a wait for a host keeps its own wait.
      if (stored.status === 'waiting' && !keepsWrittenState(stored)) {
        writeRunState(stored, { status: 'waiting', reason, at: this.clock.iso() });
      }
    });
  }

  /** Stores the tasks a child waits for as its needs, which its parent's needs path acts on. */
  async writeNeeds(child: RunEntity, waitFor: Need[]): Promise<void> {
    await this.documents.putDocument(child, ARTIFACTS.needs.kind, renderNeeds(waitFor));
  }

  /**
   * Sends the child an answer the parent holds for its open questions, with the source its head names; one with no head
   * was written as the person's. With `ids` it counts for those of them that are still open; with none open it does
   * nothing.
   */
  async deliver(child: RunEntity, text: string, ids?: string[]): Promise<Delivery> {
    const view = await this.view(child);
    // An answer from above goes only to a part that waits on its asks or whose asks were handed up, as on main.
    if (!handedUp(view.row, view.log) && !waitsOnAsks(view.row, view.log)) return 'sent';
    const { open, read } = await this.named(view, ids);
    if (open.length === 0) return 'sent';
    const head = readAnswerHead(text);
    return this.give({ view, open, read, ids }, head?.body ?? text, head?.source ?? 'person', 'subtask-person-answer');
  }

  /** The key of an answer names the event: the questions the child asked and the text that answers them. */
  private eventKey(prefix: string, child: RunEntity, open: OpenAsk[], text: string): string {
    const digest = createHash('sha256')
      .update(JSON.stringify([open.map((ask) => ask.text), text]))
      .digest('hex');
    return `${prefix}-${child.key}-${digest}`;
  }

  /**
   * Delivers the answer to a subtask run the way its step reads it. Into the subtask's chat it goes headed with who decided
   * it; through the answer command it goes bare, and the command heads it.
   */
  private async give(target: Target, text: string, source: AnswerSource, prefix: string): Promise<Delivery> {
    const { row, log } = target.view;
    if (handedUp(row, log)) {
      await this.close(target, headedAnswer(source, text));
      return 'sent';
    }
    if (SUBTASK_ASKING_STEPS.includes(row.currentStep)) return this.resume(target, headedAnswer(source, text));
    return this.send(target, text, source, this.eventKey(prefix, row, target.open, text));
  }

  /**
   * Records the answer in the subtask's own chat, where its step reads it, closes what it was given for and starts the step
   * again, as the start of the planner of `level` that answered. The start is named by the newest answer the step waits
   * for. A start that the door refuses as held is stored on the child, and one that the gate holds back for a run a
   * person stopped is not sent: the answer stays recorded either way.
   */
  private async resume(target: Target, text: string, level = 0): Promise<Delivery> {
    const child = target.view.row;
    await this.close(target, text);
    const answer = (await this.chat.answersFor(child.key, child.currentStep)).at(-1);
    const key = `subtask-${answer?.key ?? child.key}`;
    const record = { type: 'resume', key, by: 'planner', level } as const;
    return this.deliveries.start(child, record, () =>
      this.gate.resume(child, { by: 'planner', level, event: key, wait: true }),
    );
  }

  /**
   * Records the answer in the subtask's own chat and closes what it was given for, without starting the step. The
   * part's copy among the epic's questions closes with its last question. `between` runs once the answer is stored and
   * before any ask closes.
   */
  private async close(target: Target, text: string, between?: () => Promise<void>): Promise<void> {
    const { row, log } = target.view;
    await closeAsks(this.tools, row, log, { text, ids: target.ids, between, read: target.read });
    await settlePart(this.runs, this.documents, this.chat, row);
  }

  /** The answer command heads the bare text with `source`; the stored record keeps it bare with the same source. */
  private async send(target: Target, text: string, source: AnswerSource, key: string): Promise<Delivery> {
    const answers = target.open.map((ask) => ({ kind: 'question', id: ask.ids[0], body: text }));
    const record = { type: 'answer', key, by: source, level: null, answers } as const;
    const { row, log } = target.view;
    // A part that neither waits on its asks nor works is not started by an answer; a held answer stays held.
    return this.deliveries.start(row, record, async () =>
      takesAnswer(row, log) ? this.submitAnswer(row, answers, source, key) : 'stopped',
    );
  }

  /** Sends the answer command. A planner's answer the command refuses because its questions closed meanwhile changes nothing. */
  async submitAnswer(
    child: RunEntity,
    answers: { kind: string; id: string; body: string }[],
    source: AnswerSource,
    key: string,
  ): Promise<void> {
    try {
      await untilScopeHalted(this.commands.submit('answer', child.key, { answers, source }, { idempotencyKey: key }));
    } catch (error) {
      if (!refusedAsClosed(error)) throw error;
    }
  }

  /**
   * The questions the planner above reads: those of the child's research or plan, the one of its code review, or what
   * its implement escalated, which also names the earlier answer of the child's planner.
   */
  private readBody(log: PlanChatLog, read: AskRead): string {
    if (read.document) return read.document.body;
    return renderQuestions(asksForStarter(log).map((ask) => readWithEarlierAnswer(log.entries, ask)));
  }

  /**
   * A follow-up visit of the plan step in the chat of the parent, recorded like any visit of that step. It is a turn of the parent's
   * planner, ordered with the others. With a plan the planner may act on the task list, and a refused action goes back
   * to it in the same visit. The question and the decision are entries of the parent's chat; an escalation is an entry
   * of kind `escalation` instead of the decision. Null when the planner gave no usable answer.
   */
  async askAbout(
    opened: OpenedStep,
    task: Subtask,
    questions: string,
    contract: string,
    plan?: StarterPlan,
    start?: LookStart,
    attachments?: AttachmentRef[],
    ask?: string,
  ): Promise<StarterAnswerResult | Escalated | null> {
    const turn = { id: `subtask-${task.id}`, at: opened.startedAt, text: questions };
    const state: StarterState | null = plan
      ? { contract, ...plan, asker: task.id, docs: await this.conversation.docs.ofRun(opened.run.key) }
      : null;
    const readOnly = state ? await this.conversation.access.readOnlyAmong(opened.run, [...state.docs.keys()]) : [];
    const visit = await this.conversation.ordered(opened.run.key, turn, () =>
      this.conversation.visit(
        opened,
        (received) => subtaskAsks(task, questions, contract, received, plan?.tasks),
        starterAnswer,
        (value) => {
          const given = value as StarterAnswerResult | Escalated;
          if (isEscalated(given)) return [];
          return state
            ? [
                ...handBackErrors(questions, given),
                ...applyStarterAnswer(state, given, opened.startedAt).errors,
                ...answerReadOnlyErrors(given, readOnly),
              ]
            : decisionErrors(given, false);
        },
        // An ask that names its event is another input than the same words asked for another event.
        [questions, ...(ask ? [ask] : [])],
        start,
        false,
        'answer-part',
      ),
    );
    if (!visit || 'refused' in visit) return null;
    const given = visit.value as StarterAnswerResult | Escalated;
    if (!isEscalated(given)) {
      await this.documents.putDocument(
        opened.run,
        ARTIFACTS.starterAnswerResult.kind,
        ARTIFACTS.starterAnswerResult.format(given),
      );
    }
    await this.record(opened, task, questions, given, attachments);
    return isEscalated(given) ? { escalate: given.escalate } : given;
  }

  /**
   * The question and its decision, or its escalation, as entries of the parent's plan chat, so its plan window shows
   * them, with the pictures of the question. The escalation's key names the ask, so a replay hands it up once.
   */
  private async record(
    opened: OpenedStep,
    task: Subtask,
    questions: string,
    given: StarterAnswerResult | Escalated,
    attachments?: AttachmentRef[],
  ): Promise<void> {
    const key = opened.run.key;
    const at = this.clock.iso();
    const entry = { role: 'planner', state: 'taken', at } as const;
    const ask = `ask-${task.id}-${opened.startedAt}`;
    await this.chat.appendEntry(key, {
      ...entry,
      key: ask,
      kind: 'question',
      text: `Subtask ${task.id} asks: ${questions.trim()}`,
      ...(attachments?.length ? { attachments } : {}),
    });
    const answer = isEscalated(given)
      ? { key: `escalate-${ask}`, kind: 'escalation' as const, text: given.escalate.trim() }
      : { key: `decision-${task.id}-${opened.startedAt}`, kind: 'answer' as const, text: given.decision.trim() };
    await this.chat.appendEntry(key, { ...entry, ...answer });
  }
}
