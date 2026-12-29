import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Clock } from '../../../core/clock';
import { PLANNER_VIA } from '../../../contract/backlog/backlog';
import type { BacklogItemsPart } from '../../../contract/backlog/chat';
import { BacklogRepository } from '../../../history/backlog/backlog.repository';
import type { BacklogWriters } from '../../../history/backlog/writers';
import { emptyChange, type BacklogChange } from '../../../live/change';
import type { BacklogQueries } from '../queries';

export type Backlog = NonNullable<Awaited<ReturnType<BacklogRepository['findBacklog']>>>;
export type Milestone = Awaited<ReturnType<BacklogRepository['milestones']>>[number];

/** The planner's turn: its actions read and write on the turn's own writers, and their records say so. */
export interface PlannerContext {
  turn: string;
  writers: BacklogWriters;
  /** Work that must not run before the turn's writes are committed, such as removing files; a turn that is only checked drops it. */
  afterCommit: (() => Promise<void>)[];
}

/** What an action answers: the part of the backlog's page it changed for a route, nothing for the planner, which reads its own state. */
export type Outcome<Context extends PlannerContext | undefined> = Context extends PlannerContext
  ? void
  : BacklogItemsPart;

/** The answer of an action once its writes are done: the items its change touched, built as a live part is. */
export function outcome<Context extends PlannerContext | undefined>(
  queries: Pick<BacklogQueries, 'itemsPart'>,
  change: BacklogChange | null,
  context?: Context,
): Promise<Outcome<Context>> {
  return (change === null || context ? Promise.resolve() : queries.itemsPart(change)) as Promise<Outcome<Context>>;
}

/** What every backlog action needs: who acts, the backlog it acts on, and the record of the action. */
@Injectable()
export class BacklogActionSupport {
  constructor(
    private readonly backlogs: BacklogRepository,
    private readonly clock: Clock,
  ) {}

  person(actor: string | null): string {
    if (actor === null) throw new UnauthorizedException('log in to change a backlog');
    return actor;
  }

  /** Where an action reads: the planner's writers inside its turn, the repository for a person. */
  reads(context?: PlannerContext): BacklogWriters {
    return context?.writers ?? this.backlogs;
  }

  /**
   * Runs the writes of an action in the planner's transaction, or in one of their own. Every transaction tells the hub
   * what it wrote once it has committed; the planner's turn ends with its own `backlog` event.
   */
  async write<T>(context: PlannerContext | undefined, work: (writers: BacklogWriters) => Promise<T>): Promise<T> {
    if (context) {
      return work(context.writers);
    }
    return this.backlogs.transaction(work);
  }

  /**
   * Runs the writes of an action as `write` does and gives the change they made to the backlog `name`, an empty one
   * when they touched none; null inside the planner's turn, which ends with its own `backlog` event.
   */
  async change(
    context: PlannerContext | undefined,
    name: string,
    work: (writers: BacklogWriters) => Promise<void>,
  ): Promise<BacklogChange | null> {
    if (context) {
      await work(context.writers);
      return null;
    }
    const { changes } = await this.backlogs.transactionChanges(work);
    return changes.find((change) => change.backlog === name) ?? emptyChange(name);
  }

  /** Runs work that must follow a commit: at once after a person's write, or once the planner's turn has committed. */
  async afterCommit(context: PlannerContext | undefined, work: (() => Promise<void>)[]): Promise<void> {
    if (context) {
      context.afterCommit.push(...work);
      return;
    }
    for (const run of work) await run();
  }

  async load(name: string, context?: PlannerContext): Promise<Backlog> {
    const backlog = await this.reads(context).findBacklog(name);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    return backlog;
  }

  /** The backlog read inside a write, its row locked to the end of the transaction, so a write built on it loses no other. */
  async locked(writers: BacklogWriters, name: string): Promise<Backlog> {
    const backlog = await writers.findBacklog(name, true);
    if (backlog === null) throw new NotFoundException(`no backlog ${name}`);
    return backlog;
  }

  async owned(
    actor: string | null,
    name: string,
    context?: PlannerContext,
  ): Promise<{ who: string; backlog: Backlog }> {
    const who = this.person(actor);
    const backlog = await this.load(name, context);
    if (backlog.owner !== who) throw new ForbiddenException(`only ${backlog.owner} can do this on ${name}`);
    return { who, backlog };
  }

  milestone(milestones: Milestone[], number: number): Milestone {
    const found = milestones.find((milestone) => milestone.number === number);
    if (found === undefined) throw new NotFoundException(`no milestone M${number}`);
    return found;
  }

  async record(
    writers: Pick<BacklogRepository, 'recordEvent'>,
    backlogId: number,
    who: string,
    action: string,
    facts: Record<string, string>,
    context?: PlannerContext,
  ): Promise<void> {
    await writers.recordEvent(backlogId, `action:${randomUUID()}`, 'action', {
      ...facts,
      ...(context ? { via: PLANNER_VIA, turn: context.turn } : {}),
      action,
      who,
      at: this.clock.iso(),
    });
  }
}
