import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AttachmentRef } from '../../../../contract/documents/attachments';
import { AttachmentStore } from '../../../../history/files/attachment-store';
import { backlogMessageKey } from '../../../../history/backlog/message-key';
import { Clock } from '../../../../core/clock';
import { BacklogChatRepository } from '../../../../history/backlog/chat.repository';
import type { BacklogRecord } from '../../../../history/backlog/writers';
import { BacklogRepository } from '../../../../history/backlog/backlog.repository';
import { RunRepository } from '../../../../history/runs/run.repository';
import { QuestionHolds } from '../../../../steps/shared/questions/question-holds';
import { QuestionPassOn } from '../../../planner/question-pass-on';
import type { PlannerRunCommand } from '../run-port';

/** The planner's line above a question its turn left. */
const LEFT_LINE = "The planner's turn ended without answering this question, so it goes to you.";

/** True when the command answered or passed on this question: one that names other questions does not, and a message to the run is not an answer. */
function handles(command: PlannerRunCommand, runKey: string, questionId: string): boolean {
  if (command.run !== runKey) return false;
  switch (command.type) {
    case 'passOn':
      return command.question === undefined || command.question === questionId;
    case 'answer':
      return command.answers.some((answer) => answer.id === undefined || answer.id === questionId);
    case 'planChat':
    case 'replay':
    case 'rebase':
    case 'resume':
    case 'skipTask':
    case 'stop':
      return false;
  }
}

/** What became of a command of the turn: the run took it, its refusal went to the next turn as an event, or it was refused again for the same reason. */
export interface CommandOutcome {
  command: PlannerRunCommand;
  outcome: 'taken' | 'refused' | 'refused-again';
}

/** The images of a run's questions as the files of a chat message, and the copy that puts them in the chat's folder. */
interface ChatImages {
  refs: AttachmentRef[];
  copy: () => Promise<void>;
}

/** A question of a run that a turn has. */
interface TurnQuestion {
  runKey: string;
  questionId: string;
  /** The task the event named, when it did. */
  slug: string;
}

/**
 * The one rule of a question that stays with the planner only while a turn has it. A turn has the questions of its
 * own and taken-over `run-asks-planner` events and of the `command-refused` events it reads. As it ends it passes on
 * each one that is still held and that no command the run took answered or passed on, and that no refusal
 * carried on to the next turn.
 */
@Injectable()
export class LeftQuestions {
  constructor(
    private readonly chat: BacklogChatRepository,
    private readonly holds: QuestionHolds,
    private readonly passOn: QuestionPassOn,
    private readonly runs: RunRepository,
    private readonly backlogs: BacklogRepository,
    private readonly clock: Clock,
    private readonly files: AttachmentStore,
  ) {}

  /** The ids of the turn's questions that the command answers or passes on. */
  async about(turnKey: string, command: PlannerRunCommand): Promise<string[]> {
    const questions = await this.questionsOf(turnKey);
    return questions
      .filter(({ runKey, questionId }) => handles(command, runKey, questionId))
      .map((item) => item.questionId);
  }

  /**
   * The images of the questions of a run that its planner holds (the one named, or every one when none is named), as the
   * files of a chat message of the backlog, and the copy that puts them there. The chat shows a message's files from
   * its own folder, so the run's pictures are copied under names that carry their run, step and round.
   */
  async imagesOf(backlogId: number, runKey: string, question: string | undefined): Promise<ChatImages> {
    const run = await this.runs.findRun(runKey);
    const held = run ? await this.holds.held(run) : [];
    const shown = held
      .filter((item) => question === undefined || item.id === question)
      .flatMap((item) => item.parts?.attachments ?? [])
      .flatMap((file) => {
        const route = /^\/files\/([^/]+)\/images\/(.+)$/.exec(file.path ?? '');
        return route
          ? [
              {
                owner: route[1],
                picture: route[2],
                name: `${route[1]}-${route[2].replaceAll('/', '-')}`,
                size: file.size,
                ...(file.label !== undefined ? { label: file.label } : {}),
                ...(file.pair !== undefined ? { pair: file.pair } : {}),
              },
            ]
          : [];
      });
    const key = backlogMessageKey(backlogId);
    return {
      refs: shown.map(({ name, size, label, pair }) => ({
        id: name,
        name,
        size,
        ...(label !== undefined ? { label } : {}),
        ...(pair !== undefined ? { pair } : {}),
      })),
      copy: async () => {
        for (const { owner, picture, name } of shown) await this.files.copyImage(owner, picture, key, name);
      },
    };
  }

  /** Passes on each question of the turn that is still held and that no taken or carried-on command handled, and says so in the chat once per question. */
  async pass(backlog: BacklogRecord, turnKey: string, outcomes: CommandOutcome[]): Promise<void> {
    const handled = outcomes.filter(({ outcome }) => outcome !== 'refused-again').map(({ command }) => command);
    for (const [index, { runKey, questionId, slug }] of (await this.questionsOf(turnKey)).entries()) {
      if (handled.some((command) => handles(command, runKey, questionId))) continue;
      const run = await this.runs.findRun(runKey);
      const held = run ? await this.holds.held(run) : [];
      const question = held.find((item) => item.id === questionId);
      // The planner approves a question of its own approval: it answers it, so the turn's end never passes it on.
      if (!run || !question) continue;
      if (question.parts?.approval === 'planner') {
        // The planner approves it, so it is not passed on: the next turn is asked again, by an event of this turn.
        const hash = createHash('sha1').update(questionId).digest('hex').slice(0, 10);
        await this.backlogs.recordEvent(
          backlog.id as number,
          `asks-planner-again:${turnKey}:${runKey}:${hash}`,
          'run-asks-planner',
          {
            slug,
            runKey,
            questionId,
            question: question.label,
          },
        );
        continue;
      }
      // Read before the pass: a question passed on is no longer held.
      const images = await this.imagesOf(backlog.id as number, runKey, questionId);
      if ((await this.passOn.pass(run.key, questionId, LEFT_LINE)).length === 0) continue;
      await images.copy();
      await this.backlogs.addMessage({
        backlogId: backlog.id as number,
        messageKey: `${turnKey}-left-${index}`,
        author: 'planner',
        kind: 'info',
        text: `My turn ended without answering the question of ${run.key}, so it now goes to you.`,
        proposes: null,
        turn: turnKey,
        attachments: images.refs,
        offers: [],
        createdAt: this.clock.iso(),
      });
    }
  }

  /** The questions the turn has, in event order: those its events ask and those the refusals it reads name. */
  private async questionsOf(turnKey: string): Promise<TurnQuestion[]> {
    const { events } = await this.chat.itemsOfTurn(turnKey);
    const found = new Map<string, TurnQuestion>();
    for (const { kind, facts } of events) {
      let runKey = '';
      let ids: string[] = [];
      const slug = kind === 'run-asks-planner' ? (facts.slug ?? '') : '';
      if (kind === 'run-asks-planner') {
        runKey = facts.runKey;
        ids = [facts.questionId];
      } else if (kind === 'command-refused' && facts.questions) {
        runKey = facts.run;
        ids = facts.questions.split('\n');
      }
      for (const questionId of ids) found.set(`${runKey}\n${questionId}`, { runKey, questionId, slug });
    }
    return [...found.values()];
  }
}
