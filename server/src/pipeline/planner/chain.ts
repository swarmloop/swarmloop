import { createHash } from 'node:crypto';
import type { Clock } from '../../core/clock';
import type { PlanChatEntry, PlanChatLog } from '../../contract/backlog/plan-chat';
import type { AttachmentRef } from '../../contract/documents/attachments';
import { parseSubtasks, SUBTASKS_KIND, CONTRACT_KIND, type Subtask } from '../../contract/steps/subtask';
import type { DocumentRepository } from '../../history/documents/document.repository';
import type { RunEntity } from '../../history/entities';
import { pendingQuestionsOf, type PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { RunRepository } from '../../history/runs/run.repository';
import { epicsAbove } from '../../history/runs/subtasks/epics-above';
import { ARTIFACTS } from '../../steps/contract/artifacts';
import { SUBTASK_ASKING_STEPS } from '../../steps/implement/asking/question';
import { mergeHandoff } from '../../steps/shared/visits/handoff';
import type { PlanConversation } from '../../steps/shared/planning/plan-conversation';
import type { QuestionHolds } from '../../steps/shared/questions/question-holds';
import {
  isEscalated,
  type ChainAsked,
  type ChainQuestion,
  type Escalated,
} from '../../steps/shared/subtasks/subtask-ops';
import { askRecord } from '../../steps/shared/questions/answer-record';
import { withoutPlannerAnswer } from '../../steps/shared/questions/answers';
import {
  answeredBefore,
  askerOf,
  imagesOf,
  NO_PLANNER_WORDS,
  type PlannerLine,
} from '../../steps/shared/questions/question-parts';
import { normalizedText } from '../../steps/shared/visits/visit-input';
import type { OpenedStep } from '../../steps/step-run';
import type { HandUpOptions } from '../subtasks/planner-answer';
import type { SentUp } from '../../steps/shared/questions/epic-copies';
import { asksForStarter } from '../../steps/shared/starters/starter-asks';
import { recordApproval } from './approval-record';
import { escalateToPerson, releaseAsked } from './escalation';
import { askPlanner, openedFor } from './question';

/** The levels of one run that answered a question, by the normalized text of the question. */
const LEVELS_KIND = 'question_levels';
/** The keys of the question entries the chain writes into a run's plan chat. */
const ENTRY_PREFIX = 'up-';

/** What the chain needs of the levels above a subtask: its parent's planner, and its parent's questions for the person. */
interface ChainAncestors {
  /** With `asker`, the run of the task asked about, an answer that tells it to wait for tasks stores them as its needs. */
  askAbout(
    opened: OpenedStep,
    task: Subtask,
    question: string,
    contract: string,
    asker?: RunEntity,
    attachments?: AttachmentRef[],
    ask?: string,
  ): Promise<string | Escalated | null>;
  /**
   * Puts a question of a task of `parent` among the questions of `parent` for whoever started the run, with the line of
   * each planner that tried. The answer the person gave to it before, when there is one, and nothing is put.
   */
  handUp(
    parent: RunEntity,
    taskId: string,
    text: string,
    lines: PlannerLine[],
    options: HandUpOptions,
  ): Promise<string | null>;
}

/** What names an ask: its text and the images it shows, so the same words over a redrawn image are a new ask. */
function askKey(question: ChainQuestion): string {
  const shown = imagesOf(question);
  return shown ? `${normalizedText(question.text)}\n${shown}` : normalizedText(question.text);
}

/** The key of the entry a question has in the plan chat: the same question is the same entry. */
function entryKey(question: ChainQuestion): string {
  return `${ENTRY_PREFIX}${createHash('sha1').update(askKey(question)).digest('hex').slice(0, 10)}`;
}

/** The key of the escalation the run's own planner writes for a question of the chain. */
function escalationKey(question: ChainQuestion): string {
  return `escalate-${entryKey(question)}`;
}

/** The key of the entry that holds the pictures of a question that no other entry of the run's chat shows. */
function recordedKey(question: ChainQuestion): string {
  return `asked-${entryKey(question)}`;
}

/** True when an entry of the chat already holds the pictures of the question, or the question has none. */
function holdsPictures(entries: PlanChatEntry[], question: ChainQuestion): boolean {
  if (!question.attachments?.length) return true;
  const keys = [entryKey(question), escalationKey(question), recordedKey(question)];
  return entries.some((entry) => keys.includes(entry.key) && entry.attachments?.length);
}

/** The question the chain left open in a read plan chat for its planner, or null. */
export function openChainQuestion(log: Pick<PlanChatLog, 'entries'>): PlanChatEntry | null {
  return pendingQuestionsOf(log).find((entry) => entry.key.startsWith(ENTRY_PREFIX)) ?? null;
}

/** What one level gave: an answer, an escalation that goes straight to the person with the planner's words if it has them, or nothing usable. */
type Reply = { kind: 'answered'; text: string } | { kind: 'escalated'; words?: string } | { kind: 'none' };

/** What the agent reads when the top planner gave no usable reply: the picture is not approved, and it is drawn again. */
const UNAPPROVED = 'The planner gave no usable reply, so the picture is not approved yet. Draw it again as it is.';

/** The top planner's escalation of a question it approves is its answer, as the person never sees that question. */
function decidedByPlanner(question: ChainQuestion, reply: Reply): Reply {
  if (question.approval !== 'planner' || reply.kind === 'answered') return reply;
  const words = reply.kind === 'escalated' ? reply.words : undefined;
  return { kind: 'answered', text: words ?? UNAPPROVED };
}

/**
 * A question of a run climbs the planners' chain: the run's own planner, the planner of each epic above it, and last
 * whoever started the run. Each answer that changes nothing moves the same question one level up, so the chain ends at
 * the person. It never starts the run: the caller does, as a planner start of the level that answered.
 */
export class PlannerChain {
  private readonly chat: PlanChatStore;
  private readonly clock: Clock;

  constructor(
    private readonly ancestors: ChainAncestors,
    private readonly conversation: PlanConversation,
    private readonly documents: DocumentRepository,
    private readonly runs: RunRepository,
    private readonly holds?: QuestionHolds,
  ) {
    this.chat = conversation.chat;
    this.clock = conversation.clock;
  }

  async askUp(run: RunEntity, question: ChainQuestion, startLevel: number): Promise<ChainAsked> {
    const key = askKey(question);
    const above = await epicsAbove(this.runs, run);
    const starter = above.length + 1;
    const levels = await this.levels(run);
    const done = levels[key] ?? [];
    // A part's picture ask skips its own planner, so no entry of its chat would show the pictures.
    if (above.length > 0 && question.approval) await this.recordPictures(run, question);
    const first = Math.max(startLevel, await this.firstLevel(run, question, starter));
    let level = Math.min(starter, Math.max(first, done.length > 0 ? Math.max(...done) + 1 : 0));
    const lines: PlannerLine[] = [];
    for (; level < starter; level++) {
      const tried = level === 0 ? await this.own(run, question) : await this.epic(run, above, level, question);
      const reply = decidedByPlanner(question, tried);
      if (reply.kind === 'answered') {
        if (question.approval === 'planner')
          await recordApproval(this.documents, run, question, reply.text, this.clock.iso());
        await this.remember(run, levels, key, level);
        return { asked: level === 0 ? 'run-planner' : 'epic-planner', level, answer: reply.text };
      }
      lines.push({
        who: level === 0 ? 'run planner' : 'epic planner',
        text: (reply.kind === 'escalated' && reply.words) || NO_PLANNER_WORDS,
      });
      if (reply.kind === 'escalated') {
        level = starter;
        break;
      }
    }
    return this.atStarter(run, above[0] ?? null, question, { lines, levels, done, key, starter });
  }

  /** The question reached the person who started the run: their earlier answer, or the ask put to them once. */
  private async atStarter(
    run: RunEntity,
    parent: RunEntity | null,
    question: ChainQuestion,
    tried: { lines: PlannerLine[]; levels: Record<string, number[]>; done: number[]; key: string; starter: number },
  ): Promise<ChainAsked> {
    const { lines, levels, done, key, starter } = tried;
    const { entries } = await this.chat.read(run.key);
    const earlier = entries.find((entry) => entry.key === `answer-${entryKey(question)}`)?.text ?? null;
    const stored = await this.storedAnswer(run, parent, question, earlier);
    if (stored !== null) {
      // An ask an earlier version answered has no entry with its pictures: it is recorded now, so it is not asked again.
      if (!holdsPictures(entries, question)) await this.recordPictures(run, question);
      return { asked: 'starter', level: starter, answer: await this.recorded(run, question, stored) };
    }
    if (!done.includes(starter)) {
      const given = await this.toStarter(run, parent, question, lines, earlier, entries);
      await this.remember(run, levels, key, starter);
      const answer = given === null ? null : await this.recorded(run, question, given);
      return { asked: 'starter', level: starter, answer, lines };
    }
    return { asked: 'starter', level: starter, answer: null };
  }

  /**
   * The first level a question is asked at. A question the person approves is passed up by every level without
   * deciding. One the planner approves is decided by the top planner only, or held by the backlog's planner in a
   * backlog's run, where the run's own and its epics' planners do not decide it.
   */
  private async firstLevel(run: RunEntity, question: ChainQuestion, starter: number): Promise<number> {
    if (question.approval === 'person') return starter;
    if (question.approval !== 'planner') return 0;
    return (await this.holds?.ofBacklog(run)) ? starter : starter - 1;
  }

  /**
   * An answer the person gave before goes into the run's handoff, as an epic planner's decision does, so the start the
   * answer allows has another input than the start the door refused.
   */
  private async recorded(run: RunEntity, question: ChainQuestion, answer: string): Promise<string> {
    const handoff = await this.documents.latestBody(run.key, ARTIFACTS.handoff.kind);
    await this.documents.putDocument(run, ARTIFACTS.handoff.kind, mergeHandoff(handoff, question.from, answer));
    return answer;
  }

  /**
   * Appends the entry that holds the pictures of an ask no entry of the run's chat holds: taken, of kind `question` when
   * a planner approves and `escalation` when the person does. Its key names the ask, so a repeat appends it once.
   */
  private async recordPictures(run: RunEntity, question: ChainQuestion): Promise<void> {
    if (!question.attachments?.length) return;
    await this.chat.appendEntry(run.key, {
      key: recordedKey(question),
      role: 'planner',
      kind: question.approval === 'planner' ? 'question' : 'escalation',
      from: question.from,
      text: question.text,
      at: this.clock.iso(),
      state: 'taken',
      attachments: question.attachments,
    });
  }

  private async own(run: RunEntity, question: ChainQuestion): Promise<Reply> {
    const key = entryKey(question);
    const entry: PlanChatEntry = {
      key,
      role: 'planner',
      kind: 'question',
      from: question.from,
      text: question.text,
      at: this.clock.iso(),
      state: 'pending',
      ...(question.attachments?.length ? { attachments: question.attachments } : {}),
    };
    await this.chat.appendEntry(run.key, entry);
    const known = (await this.chat.read(run.key)).entries.find((item) => item.key === key) ?? entry;
    const outcome = await askPlanner(
      { chat: this.chat, conversation: this.conversation, clock: this.clock, documents: this.documents },
      run,
      known,
      question.ask,
    );
    if (outcome.kind === 'escalated' && question.approval === 'planner') {
      // The top planner has the last word on what it approves: its words are the answer, and nobody else is asked.
      await this.chat.markTaken(run.key, [outcome.escalation.key]);
      return { kind: 'escalated', words: outcome.escalation.text };
    }
    if (outcome.kind !== 'answered') return outcome.kind === 'escalated' ? { kind: 'escalated' } : { kind: 'none' };
    const answer = (await this.chat.read(run.key)).entries.find((item) => item.key === `answer-${key}`);
    return { kind: 'answered', text: answer?.text ?? '' };
  }

  /** The planner of an epic above the run, asked with that epic's contract. Its decision goes into the run's handoff. */
  private async epic(run: RunEntity, above: RunEntity[], level: number, question: ChainQuestion): Promise<Reply> {
    const epic = above[level - 1];
    const below = level === 1 ? run : above[level - 2];
    const id = below.taskId ?? below.key;
    const tasks = parseSubtasks(await this.documents.latestBody(epic.key, SUBTASKS_KIND));
    const task = tasks.find((item) => item.id === id) ?? {
      id,
      title: id,
      description: '',
      depends: [],
      files: [],
      proof: '',
      status: 'waiting' as const,
    };
    const contract = (await this.documents.latestBody(epic.key, CONTRACT_KIND)) ?? '';
    const decision = await this.ancestors.askAbout(
      openedFor(epic, this.clock),
      task,
      question.text,
      contract,
      level === 1 ? run : undefined,
      question.attachments,
      question.ask,
    );
    if (!decision) return { kind: 'none' };
    if (isEscalated(decision)) return { kind: 'escalated', words: decision.escalate };
    const handoff = await this.documents.latestBody(run.key, ARTIFACTS.handoff.kind);
    await this.documents.putDocument(run, ARTIFACTS.handoff.kind, mergeHandoff(handoff, question.from, decision));
    return { kind: 'answered', text: decision };
  }

  /** The answer the person gave before to this question of the run, asked by `question.from` or by the task of the epic above. */
  private async storedAnswer(
    run: RunEntity,
    parent: RunEntity | null,
    question: ChainQuestion,
    earlier: string | null,
  ): Promise<string | null> {
    const record = withoutPlannerAnswer(await askRecord(this.documents, run, parent), earlier);
    return answeredBefore(record, askerOf(run, question.from), question.text, imagesOf(question));
  }

  /**
   * The person who started the run is asked, through the backlog's planner when the run is a backlog's. A subtask's question goes among the questions of its parent, which the
   * person's answer reaches the task from. A run of no parent puts it among its own, as the planner's escalation does.
   * Gives the answer the person gave before when there is one; nothing is put then.
   */
  private async toStarter(
    run: RunEntity,
    parent: RunEntity | null,
    question: ChainQuestion,
    lines: PlannerLine[],
    earlier: string | null,
    entries: PlanChatEntry[],
  ): Promise<string | null> {
    // Worked out once on a hand up: the record and the part's wait both need it.
    let ofBacklog: boolean | undefined;
    if (parent) {
      if (!SUBTASK_ASKING_STEPS.includes(question.from)) {
        // The parent reads this question from its own questions, so the part's planner escalation for it is closed.
        await this.chat.markTaken(run.key, [escalationKey(question)]);
      }
      ofBacklog = (await this.holds?.ofBacklog(parent)) ?? false;
      const sent = this.sentUp(run, entries, question, ofBacklog);
      // An ask still pending in the part's chat is read by the epic's pass while the epic is not waiting.
      if (parent.status === 'waiting' || sent.questions.length === 0) {
        const given = await this.ancestors.handUp(parent, run.taskId ?? run.key, question.text, lines, {
          ...(question.attachments ? { attachments: question.attachments } : {}),
          ...(question.approval ? { approval: question.approval } : {}),
          ...(question.ask ? { ask: question.ask } : {}),
          sent,
        });
        if (given !== null) return given;
      }
    } else {
      const escalation: PlanChatEntry = {
        key: escalationKey(question),
        role: 'planner',
        kind: 'escalation',
        from: question.from,
        text: question.text,
        at: this.clock.iso(),
        state: 'pending',
        ...(question.attachments ? { attachments: question.attachments } : {}),
      };
      await this.chat.appendEntry(run.key, escalation);
      const put = await escalateToPerson(this.documents, run, escalation, question.approval, earlier, question.ask);
      if (put.kind === 'answered') {
        await this.chat.markTaken(run.key, [escalation.key]);
        return put.answer;
      }
    }
    await releaseAsked(this.runs, this.holds, run.key, ofBacklog);
    return null;
  }

  /**
   * What the part records of the copy it hands up: its pending escalation for this question, when its own planner
   * escalated it, and who holds the copy. A picture, a need or a refused start of another step lists nothing.
   */
  private sentUp(run: RunEntity, entries: PlanChatEntry[], question: ChainQuestion, ofBacklog: boolean): SentUp {
    const key = escalationKey(question);
    const pending = asksForStarter({ entries }).filter((entry) => entry.key === key);
    return {
      part: run,
      questions: pending.map((entry) => entry.key),
      holder: ofBacklog ? 'backlog' : 'person',
    };
  }

  private async levels(run: RunEntity): Promise<Record<string, number[]>> {
    try {
      return JSON.parse((await this.documents.latestBody(run.key, LEVELS_KIND)) ?? '{}') as Record<string, number[]>;
    } catch {
      return {};
    }
  }

  private async remember(run: RunEntity, levels: Record<string, number[]>, key: string, level: number): Promise<void> {
    const done = levels[key] ?? [];
    await this.documents.putDocument(run, LEVELS_KIND, JSON.stringify({ ...levels, [key]: [...done, level] }));
  }
}
