import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import type { RunEntity } from '../../history/entities';
import { RunRepository } from '../../history/runs/run.repository';
import { runBusy } from '../../history/commands/run-busy';
import { DocumentRepository } from '../../history/documents/document.repository';
import { CheckoutRepository } from '../../history/accounts/checkout.repository';
import { PipelineService } from '../../pipeline/pipeline.service';
import { PlannerTurns } from '../../pipeline/planner/turns';
import { AnswersBody, AnswerSource, FlowItem, FlowView } from '../../contract/api';
import { requireRun, RunQueriesService } from '../run-queries/run-queries.service';
import { Clock } from '../../core/clock';
import { headedAnswer } from '../../steps/shared/questions/answers';
import { recordAnswers, type GivenAnswer } from '../../steps/shared/questions/answer-record';
import { askerOf, imagesOf } from '../../steps/shared/questions/question-parts';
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
    @Optional() private readonly turns?: PlannerTurns,
    @Optional() private readonly redMain?: RedMainWait,
  ) {}

  async answers(key: string, body: AnswersBody, source: AnswerSource, waitsForMain?: string): Promise<FlowView> {
    requireSource(source);
    const run = await this.idleRun(key);
    const incoming = body.answers ?? [];
    const view = await this.queries.flow(key);
    for (const item of view.items) {
      const found = incoming.find((answer) => answer.kind === item.kind && answer.id === item.id);
      if (!found?.body?.trim()) {
        throw new BadRequestException('answers are missing');
      }
    }
    const questions = incoming.filter((answer) => answer.kind === 'question' && answer.id && answer.body?.trim());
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

  /** The run, when nothing holds it: a held run or one in flight refuses before anything is written, so a resend starts clean. */
  private async idleRun(key: string): Promise<RunEntity> {
    const run = await requireRun(this.runs, key);
    if (this.runs.held(run) || this.pipeline.claimed(key)) throw runBusy(key, run);
    return run;
  }

  /** One message answers the run: the oldest open paste item, else every open question with the one text. */
  async fromMessage(key: string, message: string, source: AnswerSource, waitsForMain?: string): Promise<FlowView> {
    requireSource(source);
    const run = await this.idleRun(key);
    const text = message.trim();
    const { items } = await this.queries.flow(key);
    const paste = items.find((item) => item.kind === 'paste');
    if (!text || items.length === 0) {
      throw new BadRequestException('answers are missing');
    }
    if (paste) {
      await this.checkouts.savePaste(key, paste.id, text);
    } else {
      await this.saveQuestions(run, this.messagePairs(items, headedAnswer(source, text)), items);
    }
    return this.start(key, waitsForMain);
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

  /** Offers the answers, then starts the run, or holds it for the fix of the main of `waitsForMain` when the backlog planner gave that. */
  private async start(key: string, waitsForMain?: string): Promise<FlowView> {
    await this.turns?.offerAnswers(key);
    if (waitsForMain !== undefined && this.redMain) {
      await this.redMain.hold(await requireRun(this.runs, key), waitsForMain);
      return this.queries.flow(key);
    }
    this.commands.demandStart(key, await this.pipeline.startDetached(key));
    return this.queries.flow(key);
  }
}
