import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { isSubtask } from '../../contract/steps/subtask';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PlannerTurns } from '../../pipeline/planner/turns';
import { SubtaskPort } from '../../pipeline/subtasks/port';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import { AnswersBody, AnswerSource, FlowItem, FlowView } from '../../contract/api';
import { requireRun, RunQueriesService } from '../run-queries/run-queries.service';
import { Clock } from '../../core/clock';
import { headedAnswer } from '../../steps/shared/questions/answers';
import { recordAnswers, type GivenAnswer } from '../../steps/shared/questions/answer-record';
import { askerOf, imagesOf } from '../../steps/shared/questions/question-parts';
import { settlePart } from '../../steps/shared/questions/epic-copies';
import { closedRefusal } from '../../steps/shared/questions/part-asks';
import { questionTask } from '../../steps/shared/subtasks/subtask-question-line';
import { RedMainWait } from '../../pipeline/backlog/main/red-main-wait';
import { RunCommandsService } from './run-commands.service';

/** An answer says who decided it; one that does not is refused before anything is written. */
function requireSource(source: unknown): void {
  if (source !== 'planner' && source !== 'person') throw new BadRequestException('answer source is missing');
}

@Injectable()
export class RunAnswersService {
  constructor(
    private readonly runs: RunRepository,
    private readonly documents: DocumentRepository,
    private readonly checkouts: CheckoutRepository,
    private readonly pipeline: PipelineService,
    private readonly queries: RunQueriesService,
    private readonly commands: RunCommandsService,
    private readonly clock: Clock,
    private readonly subtasks: SubtaskPort,
    private readonly chat: PlanChatStore,
    @Optional() private readonly turns?: PlannerTurns,
    @Optional() private readonly redMain?: RedMainWait,
  ) {}

  async answers(key: string, body: AnswersBody, source: AnswerSource, waitsForMain?: string): Promise<FlowView> {
    requireSource(source);
    const run = await requireRun(this.runs, key);
    const incoming = body.answers ?? [];
    const view = await this.queries.flow(key);
    const asked = incoming.filter((answer) => answer.kind === 'question' && answer.id && answer.body?.trim());
    const questions = source === 'planner' ? await this.stillOpen(run, asked, view.items) : asked;
    await this.saveQuestions(
      run,
      questions.map((answer) => [answer.id ?? '', headedAnswer(source, answer.body?.trim() ?? '')]),
      view.items,
    );
    for (const answer of incoming.filter((item) => item.kind === 'paste' && item.id && item.body?.trim())) {
      await this.checkouts.savePaste(key, answer.id ?? '', answer.body?.trim() ?? '');
    }
    return this.start(key, waitsForMain);
  }

  /** One message answers the run: the oldest open paste item, else every open question with the one text. */
  async fromMessage(key: string, message: string, source: AnswerSource, waitsForMain?: string): Promise<FlowView> {
    requireSource(source);
    const run = await requireRun(this.runs, key);
    const text = message.trim();
    const { items } = await this.queries.flow(key);
    const paste = items.find((item) => item.kind === 'paste');
    if (!text || items.length === 0) {
      throw new BadRequestException('answers are missing');
    }
    if (paste) {
      await this.checkouts.savePaste(key, paste.id, text);
    } else {
      if (source === 'planner') this.requireOpen(run, items);
      await this.saveQuestions(run, this.messagePairs(items, headedAnswer(source, text)), items);
    }
    return this.start(key, waitsForMain);
  }

  /**
   * A planner's answer counts for the questions it names that are still open, and is refused when they are all closed.
   * A part's questions are read from the part; an epic's copies of a part's questions are open while the view lists them
   * with no answer; any other question is taken as given.
   */
  private async stillOpen<T extends { id?: string }>(run: RunEntity, asked: T[], items: FlowItem[]): Promise<T[]> {
    const part = isSubtask(run);
    const checked = asked.flatMap((answer) => (answer.id && (part || questionTask(answer.id)) ? [answer.id] : []));
    if (checked.length === 0) return asked;
    const open = new Set(part ? await this.subtasks.openAsks(run, checked) : this.openCopies(checked, items));
    const kept = asked.filter((answer) => !checked.includes(answer.id ?? '') || open.has(answer.id ?? ''));
    if (kept.length === 0) throw closedRefusal();
    return kept;
  }

  /** The ids among `ids` that are copies of a part's question the view lists without an answer. */
  private openCopies(ids: string[], items: FlowItem[]): string[] {
    return ids.filter(
      (id) =>
        questionTask(id) && items.some((item) => item.kind === 'question' && item.id === id && !item.answer.trim()),
    );
  }

  /** A planner's message answers an open question; with none open on a part, or only copies closed, it is refused. */
  private requireOpen(run: RunEntity, items: FlowItem[]): void {
    const questions = items.filter((item) => item.kind === 'question');
    const copies = questions.every((item) => questionTask(item.id));
    if (questions.length > 0 && (isSubtask(run) || copies) && questions.every((item) => item.answer.trim())) {
      throw closedRefusal();
    }
  }

  /**
   * The pairs one message makes: it answers the open questions that have no answer yet, and every question that already
   * has one keeps it. When all have an answer, the message answers them all again.
   */
  private messagePairs(items: FlowItem[], text: string): string[][] {
    const questions = items.filter((item) => item.kind === 'question');
    const open = questions.filter((item) => !item.answer.trim());
    const target = open.length > 0 ? open : questions;
    return questions.map((item) => [item.id, target.includes(item) ? text : item.answer]);
  }

  /**
   * Records one answer of asker, decision, answer and time per answered question, so the question is never asked again:
   * the item's parts give the asker and the decision, and a line the view does not show falls back to the run's own asker.
   */
  private async saveQuestions(run: RunEntity, pairs: string[][], items: FlowItem[]): Promise<void> {
    await this.recordGiven(run, pairs, items);
    // The epic's copy of a part's question closes with its last question, however it was answered.
    if (isSubtask(run)) await settlePart(this.runs, this.documents, this.chat, run);
  }

  private async recordGiven(run: RunEntity, pairs: string[][], items: FlowItem[]): Promise<void> {
    await recordAnswers(
      this.documents,
      run,
      pairs.map(([question, answer]): GivenAnswer => {
        const parts = items.find((item) => item.kind === 'question' && item.id === question)?.parts;
        const images = parts ? imagesOf(parts) : '';
        return {
          line: question,
          asker: parts ? (parts.asker ?? '') : askerOf(run, run.currentStep),
          decide: parts?.decide ?? question,
          answer,
          at: this.clock.iso(),
          ...(images ? { images } : {}),
        };
      }),
    );
  }

  /**
   * Offers the answers, then starts the run when it stands idle, or holds it for the fix of the main of `waitsForMain`
   * when the backlog planner gave that. A run that works is not started: it reads the answer at its next pass or step.
   */
  private async start(key: string, waitsForMain?: string): Promise<FlowView> {
    await this.turns?.offerAnswers(key);
    const run = await requireRun(this.runs, key);
    if (this.runs.held(run) || this.pipeline.claimed(key)) return this.queries.flow(key);
    if (waitsForMain !== undefined && this.redMain) {
      await this.redMain.hold(run, waitsForMain);
      return this.queries.flow(key);
    }
    this.commands.demandStart(key, await this.pipeline.startDetached(key));
    return this.queries.flow(key);
  }
}
