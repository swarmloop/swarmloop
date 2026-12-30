import { ConflictException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import type { EndDecisionBody, RecordDecisionBody } from '../../../contract/commands/backlog-actions';
import type { DecisionRecord } from '../../../history/backlog/writers';
import { Clock } from '../../../core/clock';
import { BacklogActionSupport, outcome, type Milestone, type Outcome, type PlannerContext } from './action-support';
import { BacklogQueries } from '../queries';

type SaidBy = NonNullable<DecisionRecord['saidBy']>;

/**
 * Records and ends the decisions of a backlog. Every refusal is checked before the first write, since a planner's turn
 * has no savepoint: a write made before a refusal would stay in its transaction.
 */
@Injectable()
export class BacklogDecisionActions {
  constructor(
    private readonly queries: BacklogQueries,
    private readonly support: BacklogActionSupport,
    private readonly clock: Clock,
  ) {}

  /** Records a line; a line of a milestone holds until it is accepted, and each `replaces` id ends at once. */
  async recordDecision<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: RecordDecisionBody,
    context?: Context,
    saidBy: SaidBy = context ? 'planner' : 'person',
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const backlogId = backlog.id as number;
    const replaces = body.replaces ?? [];
    const change = await this.support.change(context, name, async (writers) => {
      // Every refusal is checked before the first write: the replaced lines are checked, then ended.
      if (body.milestone !== undefined) {
        this.openMilestone(await writers.milestones(backlogId), body.milestone);
      }
      if (replaces.length > 0) {
        this.checkReplaced(await writers.decisionsByIds(backlogId, replaces), replaces);
        await writers.endDecisions(backlogId, { ids: replaces }, 'replaced by a newer decision', this.clock.iso());
      }
      await writers.addDecision({
        backlogId,
        text: body.text,
        who,
        createdAt: this.clock.iso(),
        milestone: body.milestone ?? null,
        saidBy,
      });
      await this.support.record(writers, backlogId, who, 'record decision', {}, context);
    });
    return outcome(this.queries, change, context);
  }

  /** Ends a line that holds, or with `andOlder` the open old lines up to it; the reason is kept with the line. */
  async endDecision<Context extends PlannerContext | undefined = undefined>(
    actor: string | null,
    name: string,
    body: EndDecisionBody,
    context?: Context,
  ): Promise<Outcome<Context>> {
    const who = this.support.person(actor);
    const backlog = await this.support.load(name, context);
    const backlogId = backlog.id as number;
    const { decision, andOlder, reason } = body;
    const change = await this.support.change(context, name, async (writers) => {
      const [line] = await writers.decisionsByIds(backlogId, [decision]);
      const open = this.openLine(line, decision);
      if (andOlder && open.saidBy) {
        throw new BadRequestException(`decision #${decision} has a speaker: andOlder ends old lines only`);
      }
      const which = andOlder ? { oldUpTo: decision } : { ids: [decision] };
      await writers.endDecisions(backlogId, which, reason, this.clock.iso());
      await this.support.record(writers, backlogId, who, 'end decision', { decision: `#${decision}` }, context);
    });
    return outcome(this.queries, change, context);
  }

  /** A line can hold until a milestone that is not accepted yet; an accepted milestone ends its lines at once. */
  private openMilestone(milestones: Milestone[], number: number): void {
    if (this.support.milestone(milestones, number).status === 'accepted') {
      throw new ConflictException(`M${number} is accepted, so a decision cannot hold until it`);
    }
  }

  /** The line with this id, which must be a line of this backlog that has not ended; old lines count as open. */
  private openLine(line: DecisionRecord | undefined, id: number): DecisionRecord {
    if (line === undefined) throw new NotFoundException(`no decision #${id} in this backlog`);
    if (line.endedAt) throw new ConflictException(`decision #${id} has already ended`);
    return line;
  }

  /** Each line a new one replaces must be an open line of this backlog. */
  private checkReplaced(lines: DecisionRecord[], ids: number[]): void {
    const found = new Map(lines.map((line) => [line.id as number, line] as const));
    for (const id of ids) this.openLine(found.get(id), id);
  }
}
