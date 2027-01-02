import { HttpException, Injectable } from '@nestjs/common';
import { isRunAction } from '../../../agent-result/definitions/backlog-turn';
import type { BacklogTurnAction, BacklogTurnResult } from '../../../agent-result/definitions/backlog-turn';
import type { MessageKind, StartOffer } from '../../../contract/backlog/chat';
import type { AttachmentRef } from '../../../contract/documents/attachments';
import { Clock } from '../../../core/clock';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { BacklogChatRepository } from '../../../history/backlog/chat.repository';
import type { BacklogRecord, BacklogWriters } from '../../../history/backlog/writers';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import { LeftQuestions, type CommandOutcome } from './facts/left-questions';
import { commandOf, PlannerBacklogCalls } from './backlog-calls';
import { PlannerRules } from './rules';
import { PlannerRunPort, type PlannerRunCommand } from './run-port';
import { describeAction, describeCommand } from './words';
import { waitsLine, type ReadyMilestones } from './turns/ready-milestones';

/** An action the server did not take, and why. */
interface Dropped {
  index: number;
  action: BacklogTurnAction;
  reason: string;
}

/** What the rules and the service made of the actions of a turn. */
interface Evaluation {
  /** The number of the milestone the turn proposed, when it did. */
  proposed: number | null;
  /** The starts the turn offers the owner, each with the line that says it. */
  offers: { offer: StartOffer; text: string }[];
  dropped: Dropped[];
  /** The reasons the planner gave for the answers it wrote itself. */
  infos: { index: number; text: string; attachments: AttachmentRef[] }[];
  /** The work the actions left for once the turn has committed. */
  afterCommit: (() => Promise<void>)[];
}

/** An action whose reason is shown to the person as an info line: an answer, a decision, or why a question was passed on or a decision ended. */
function showsReason(action: BacklogTurnAction): boolean {
  return (
    action.action === 'answerRun' ||
    action.action === 'recordDecision' ||
    action.action === 'passQuestion' ||
    action.action === 'endDecision'
  );
}

/** Thrown to end `check`'s transaction: nothing it wrote stays. */
class CheckEnded extends Error {
  constructor(
    readonly evaluation: Evaluation,
    readonly asks: string[],
  ) {
    super('check ended');
  }
}

/** Applies a turn's result: its actions through the action service in one transaction, then its commands to the runs, each once. */
@Injectable()
export class PlannerTurnActions {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly chat: BacklogChatRepository,
    private readonly rules: PlannerRules,
    private readonly calls: PlannerBacklogCalls,
    private readonly port: PlannerRunPort,
    private readonly clock: Clock,
    private readonly left: LeftQuestions,
  ) {}

  /**
   * The refusals of a result of the turn as lines for a person, written nothing: what `apply` would drop. With `ready`,
   * a milestone the turn was told is ready that the answer leaves waiting is one more line, once in the turn.
   */
  async check(
    backlogName: string,
    turnKey: string,
    value: BacklogTurnResult,
    ready?: ReadyMilestones,
  ): Promise<string[]> {
    const backlog = await this.load(backlogName);
    try {
      await this.backlogs.transaction(async (writers) => {
        const evaluation = await this.evaluate(backlog, turnKey, value, writers);
        throw new CheckEnded(evaluation, (await ready?.ask(writers, backlog.id as number)) ?? []);
      });
    } catch (error) {
      if (error instanceof CheckEnded) {
        const dropped = error.evaluation.dropped.map(({ action, reason }) => `${describeAction(action)}: ${reason}`);
        return [...dropped, ...error.asks];
      }
      throw error;
    }
    return [];
  }

  /** A turn that is applied is only sent again; one that is done is left as it is. */
  async apply(backlogName: string, turnKey: string, value: BacklogTurnResult, ready?: ReadyMilestones): Promise<void> {
    const backlog = await this.load(backlogName);
    const turn = await this.chat.findTurn(turnKey);
    if (turn?.status === 'done') return;
    if (turn?.status !== 'applied') await this.write(backlog, turnKey, value, ready);
    await this.send(backlog, turnKey);
  }

  private async write(
    backlog: BacklogRecord,
    turnKey: string,
    value: BacklogTurnResult,
    ready?: ReadyMilestones,
  ): Promise<void> {
    const turn = await this.chat.findTurn(turnKey);
    const afterCommit: (() => Promise<void>)[] = [];
    await this.backlogs.transaction(async (writers) => {
      const evaluation = await this.evaluate(backlog, turnKey, value, writers);
      afterCommit.push(...evaluation.afterCommit);
      await this.lines(writers, backlog, turnKey, value, evaluation);
      for (const number of (await ready?.waiting(writers, backlog.id as number)) ?? []) {
        await this.say(writers, backlog, `${turnKey}-waits-${number}`, turnKey, waitsLine(number), 'info');
      }
      await writers.saveTurn({
        backlogId: backlog.id as number,
        reason: '',
        nextTryAt: null,
        createdAt: this.clock.iso(),
        ...turn,
        turnKey,
        status: 'applied',
      });
    });
    for (const run of afterCommit) await run();
  }

  /** The recorded commands go out with the key of their place in the turn, so a resend runs none twice. */
  private async send(backlog: BacklogRecord, turnKey: string): Promise<void> {
    const outcomes: CommandOutcome[] = [];
    for (const { index, command } of await this.calls.recorded(backlog.id as number, turnKey)) {
      try {
        await this.port.send(command, backlog.owner, `${turnKey}-action-${index}`);
        outcomes.push({ command, outcome: 'taken' });
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        outcomes.push({ command, outcome: await this.refused(backlog, turnKey, index, command, error.message) });
      }
    }
    await this.left.pass(backlog, turnKey, outcomes);
    const turn = await this.chat.findTurn(turnKey);
    if (turn) await this.chat.saveTurn({ ...turn, status: 'done' });
  }

  /**
   * A command a run refused comes back to the planner as an event of the backlog. One refused again for the same
   * reason as the refusal this turn answers is left to the person, with a line that names it. The event names the
   * questions the command was about, so the next turn has them.
   */
  private async refused(
    backlog: BacklogRecord,
    turnKey: string,
    index: number,
    command: PlannerRunCommand,
    reason: string,
  ): Promise<CommandOutcome['outcome']> {
    const key = `${turnKey}-sent-${index}`;
    const refusedCommand = describeCommand(command);
    const { events } = await this.chat.itemsOfTurn(turnKey);
    const again = events.some(
      (event) =>
        event.kind === 'command-refused' &&
        event.facts.refusedCommand === refusedCommand &&
        event.facts.reason === reason,
    );
    if (again) {
      await this.say(this.backlogs, backlog, key, turnKey, `I did not ${refusedCommand}: ${reason}`, 'refused');
      return 'refused-again';
    }
    const questions = await this.left.about(turnKey, command);
    await this.backlogs.transaction(async (writers) => {
      const facts = {
        run: command.run,
        refusedCommand,
        reason,
        ...(questions.length > 0 ? { questions: questions.join('\n') } : {}),
      };
      await writers.recordEvent(backlog.id as number, `command-refused:${turnKey}:${index}`, 'command-refused', facts);
      await this.say(writers, backlog, key, turnKey, `${command.run} refused the command: ${reason}`, 'refused');
    });
    return 'refused';
  }

  /** Runs the rules and then the service for each action, in order, on the given writers. A refusal drops that action only. */
  private async evaluate(
    backlog: BacklogRecord,
    turn: string,
    value: BacklogTurnResult,
    writers: BacklogWriters,
  ): Promise<Evaluation> {
    const afterCommit: (() => Promise<void>)[] = [];
    const call = { owner: backlog.owner, backlog, context: { turn, writers, afterCommit } };
    const result: Evaluation = { proposed: null, offers: [], dropped: [], infos: [], afterCommit };
    for (const [index, given] of value.actions.entries()) {
      try {
        const judged = await this.rules.judge(writers, backlog, given, turn);
        if ('refusal' in judged) {
          result.dropped.push({ index, action: given, reason: judged.refusal });
          continue;
        }
        const action = judged.action;
        if (action.action === 'offerRun') {
          const offer =
            action.milestone === undefined ? { task: action.task as string } : { milestone: action.milestone };
          result.offers.push({ offer, text: action.reason || describeAction(action) });
          continue;
        }
        if (isRunAction(action)) await this.calls.record(call, index, commandOf(action));
        else await this.calls.run(call, action);
        // Numbers only grow, so the first milestone the turn proposes is the one its message proposes.
        if (action.action === 'proposeMilestone' && result.proposed === null) {
          const numbers = (await writers.milestones(backlog.id as number)).map((milestone) => milestone.number);
          result.proposed = Math.max(...numbers);
        }
        if (showsReason(action) && action.reason) {
          // A question passed on shows its images in the chat, so the person sees what is asked.
          const shown =
            action.action === 'passQuestion'
              ? await this.left.imagesOf(backlog.id as number, action.run, action.question)
              : { refs: [], copy: () => Promise.resolve() };
          result.afterCommit.push(shown.copy);
          result.infos.push({ index, text: action.reason, attachments: shown.refs });
        }
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        result.dropped.push({ index, action: given, reason: error.message });
      }
    }
    return result;
  }

  /** The planner's lines of the turn: what it said, why it answered, and each action it dropped. */
  private async lines(
    writers: BacklogWriters,
    backlog: BacklogRecord,
    turn: string,
    value: BacklogTurnResult,
    evaluation: Evaluation,
  ): Promise<void> {
    const { proposed, offers } = evaluation;
    const said = value.say.trim() ? value.say : offers.map(({ text }) => text).join('\n');
    if (said) {
      const starts = offers.map(({ offer }) => offer);
      await this.say(writers, backlog, `${turn}-say`, turn, said, 'message', proposed, starts);
    }
    for (const { index, text, attachments } of evaluation.infos) {
      await this.say(writers, backlog, `${turn}-info-${index}`, turn, text, 'info', null, [], attachments);
    }
    for (const { index, action, reason } of evaluation.dropped) {
      const text = `I did not ${describeAction(action)}: ${reason}`;
      await this.say(writers, backlog, `${turn}-refused-${index}`, turn, text, 'refused');
    }
  }

  private say(
    writers: Pick<BacklogWriters, 'addMessage'>,
    backlog: BacklogRecord,
    key: string,
    turn: string,
    text: string,
    kind: MessageKind,
    proposes: number | null = null,
    offers: StartOffer[] = [],
    attachments: AttachmentRef[] = [],
  ): Promise<boolean> {
    return writers.addMessage({
      backlogId: backlog.id as number,
      messageKey: key,
      author: 'planner',
      kind,
      text,
      proposes,
      turn,
      attachments,
      offers,
      createdAt: this.clock.iso(),
    });
  }

  private async load(name: string): Promise<BacklogRecord> {
    const backlog = await this.backlogs.findBacklog(name);
    if (backlog === null) throw new SwarmloopError(`no backlog ${name}`);
    return backlog;
  }
}
