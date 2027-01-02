import { BadRequestException, ConflictException } from '@nestjs/common';
import type { MilestoneStatus } from '../../../contract/backlog/backlog';
import { milestoneWorkDone } from '../../../contract/steps/milestone-work';
import { settled, type Subtask } from '../../../contract/steps/subtask';
import type { BacklogTaskRecord } from '../../../history/backlog/backlog.repository';

const TRANSITIONS: Record<MilestoneStatus, MilestoneStatus[]> = {
  queued: ['active'],
  active: ['accepted', 'queued'],
  accepted: [],
};

/** Every repository is a checkout project; the list is not empty and has no repeat. */
export function checkRepositories(repositories: unknown, checkouts: string[]): string[] {
  if (!Array.isArray(repositories) || repositories.length === 0) {
    throw new BadRequestException('a backlog needs at least one repository');
  }
  const names = repositories as unknown[];
  for (const name of names) {
    if (typeof name !== 'string' || !checkouts.includes(name)) {
      throw new BadRequestException(`${String(name)} is not a checkout project`);
    }
  }
  return [...new Set(names as string[])];
}

export function checkText(text: unknown, what: string): string {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new BadRequestException(`${what} is empty`);
  }
  return text.trim();
}

/** The status a milestone may move to, or a 409 that names both. */
export function checkTransition(from: MilestoneStatus, to: MilestoneStatus): MilestoneStatus {
  if (!TRANSITIONS[from].includes(to)) {
    throw new ConflictException(`a ${from} milestone cannot become ${to}`);
  }
  return to;
}

/** A 409 that says what is left, unless the milestone's work is done (see `milestoneWorkDone`). */
export function checkWorkDone(number: number, tasks: Pick<Subtask, 'status'>[]): void {
  if (milestoneWorkDone(tasks)) return;
  const unsettled = tasks.filter((task) => !settled(task)).length;
  throw new ConflictException(
    `M${number} is not done: ${unsettled > 0 ? `${unsettled} ${unsettled === 1 ? 'task is' : 'tasks are'} not merged or skipped` : 'it has no tasks'}`,
  );
}

/** The fields of a task that the order check reads. */
type OrderedTask = Pick<BacklogTaskRecord, 'slug' | 'depends' | 'chained' | 'status' | 'milestoneId'>;

/** A milestone that is started or queued ahead of the milestone one of its unfinished tasks needs, which is not active or queued before it. */
interface OrderBreak {
  needing: QueuedMilestone;
  needed: QueuedMilestone;
}

/**
 * The breaks of one order: for each checked milestone, in start order, each unfinished task waits for the unfinished tasks its
 * written dependencies resolve to (a chain edge is not written, so it is no need). A needed task breaks the order when its milestone is neither active nor queued before the milestone that needs it.
 */
function orderBreaks(milestones: QueuedMilestone[], tasks: OrderedTask[], checked: number[]): OrderBreak[] {
  const order = milestoneStartOrder(milestones);
  const at = (milestone: QueuedMilestone) => order.indexOf(milestone.id);
  const started = milestones.filter((milestone) => checked.includes(milestone.id)).sort((a, b) => at(a) - at(b));
  const breaks: OrderBreak[] = [];
  for (const needing of started) {
    for (const task of tasks.filter((other) => other.milestoneId === needing.id && !settled(other))) {
      const written = task.depends.filter((slug) => !(task.chained ?? []).includes(slug));
      for (const slug of written) {
        const needed = tasks.find((other) => other.slug === slug);
        if (needed === undefined || settled(needed)) continue;
        const owner = milestones.find((milestone) => milestone.id === needed.milestoneId);
        if (owner === undefined || owner.id === needing.id) continue;
        const first = owner.status === 'active' || (owner.status === 'queued' && at(owner) < at(needing));
        if (!first) breaks.push({ needing, needed: owner });
      }
    }
  }
  return breaks;
}

const breakKey = ({ needing, needed }: OrderBreak) => `${needing.id}>${needed.id}`;

/**
 * Refuses a task write or a queue that puts a milestone ahead of one its unfinished tasks need, with the first such pair in words.
 * With `before`, the tasks as they were read before a write (the same milestones), only a break the write makes is refused: one already there stays as it is.
 */
export function checkMilestoneOrder(
  milestones: QueuedMilestone[],
  tasks: OrderedTask[],
  checked: number[],
  before?: OrderedTask[],
): void {
  const known = new Set(before ? orderBreaks(milestones, before, checked).map(breakKey) : []);
  const found = orderBreaks(milestones, tasks, checked).find((conflict) => !known.has(breakKey(conflict)));
  if (found === undefined) return;
  const { needing, needed } = found;
  throw new ConflictException(
    `M${needing.number} cannot come before M${needed.number} in the queue: it needs M${needed.number}'s unfinished tasks`,
  );
}

interface QueuedMilestone {
  id: number;
  number: number;
  status: MilestoneStatus;
  queuedAfterId?: number | null;
}

interface MilestoneMove {
  id: number;
  status: MilestoneStatus;
  queuedAfterId: number | null;
}

/**
 * A group of milestones in the order their stored `queuedAfterId` links give: a milestone whose link points outside the
 * group starts a chain, each chain runs from its head to the milestone linked behind it, and the chains and the
 * unlinked ones follow by number. A link that closes a cycle is cut where it comes back.
 */
export function orderByQueue<Milestone extends QueuedMilestone>(group: Milestone[]): Milestone[] {
  const byNumber = [...group].sort((left, right) => left.number - right.number);
  const ids = new Set(byNumber.map((milestone) => milestone.id));
  const ordered: Milestone[] = [];
  const seen = new Set<number>();
  const follow = (head: Milestone) => {
    let at: Milestone | undefined = head;
    while (at !== undefined && !seen.has(at.id)) {
      seen.add(at.id);
      ordered.push(at);
      const behind: number = at.id;
      at = byNumber.find((other) => other.queuedAfterId === behind && !seen.has(other.id));
    }
  };
  byNumber
    .filter(({ queuedAfterId }) => queuedAfterId === undefined || queuedAfterId === null || !ids.has(queuedAfterId))
    .forEach(follow);
  byNumber.forEach(follow);
  return ordered;
}

/** The ids of the milestones that have a task, of any status. */
export function milestonesWithTasks(tasks: Pick<BacklogTaskRecord, 'milestoneId'>[]): Set<number> {
  return new Set(
    tasks.flatMap((task) => (task.milestoneId === null || task.milestoneId === undefined ? [] : [task.milestoneId])),
  );
}

/**
 * The one rule for which milestone is active. A milestone is active only while it has a task.
 * An active milestone with no task goes back to the queue, first in it. With none active, the first queued milestone in
 * queue order that has a task becomes active. Of several active ones with a task the lowest-numbered stays and each later one
 * queues behind the chain so far, followed by its own chain. A milestone with no task waits in its place and holds none behind it.
 * The others stay linked behind the active one in order. A milestone already in the right place gets no move.
 * Every status change goes through `checkTransition`.
 */
export function keepOneActiveMilestone(milestones: QueuedMilestone[], withTask: ReadonlySet<number>): MilestoneMove[] {
  const live = milestones.filter((milestone) => milestone.status !== 'accepted');
  const byId = new Map(live.map((milestone) => [milestone.id, milestone]));
  const order = milestoneStartOrder(live).map((id) => byId.get(id) as QueuedMilestone);
  const demoted = order.filter((milestone) => milestone.status === 'active' && !withTask.has(milestone.id));
  const others = order.filter((milestone) => !demoted.includes(milestone));
  const head =
    others.find((milestone) => milestone.status === 'active') ?? others.find((milestone) => withTask.has(milestone.id));
  const placed =
    head === undefined ? [...demoted, ...others] : [head, ...demoted, ...others.filter((other) => other !== head)];
  const moves: MilestoneMove[] = [];
  placed.forEach((milestone, index) => {
    const status: MilestoneStatus = milestone === head ? 'active' : 'queued';
    const queuedAfterId = index === 0 ? null : placed[index - 1].id;
    if (status === milestone.status && queuedAfterId === (milestone.queuedAfterId ?? null)) return;
    if (status !== milestone.status) checkTransition(milestone.status, status);
    moves.push({ id: milestone.id, status, queuedAfterId });
  });
  return moves;
}

/**
 * The ids of the milestones in the order they start in: each active milestone, lowest number first, followed by the
 * chain queued behind it, then the other queued milestones in their stored queue order (see `orderByQueue`), then every other milestone by number.
 */
export function milestoneStartOrder(milestones: QueuedMilestone[]): number[] {
  const byNumber = [...milestones].sort((left, right) => left.number - right.number);
  const order: number[] = [];
  for (const active of byNumber.filter((milestone) => milestone.status === 'active')) {
    let at: number | undefined = active.id;
    while (at !== undefined && !order.includes(at)) {
      order.push(at);
      const behind: number = at;
      at = byNumber.find((other) => other.status === 'queued' && other.queuedAfterId === behind)?.id;
    }
  }
  const rest = byNumber.filter((milestone) => !order.includes(milestone.id));
  for (const milestone of orderByQueue(rest.filter((other) => other.status === 'queued'))) order.push(milestone.id);
  for (const milestone of rest) if (!order.includes(milestone.id)) order.push(milestone.id);
  return order;
}

/** The milestone a new one queues behind: the last one, in start order, that is not accepted; null when there is none. */
export function endOfQueue(milestones: QueuedMilestone[]): number | null {
  const live = milestones.filter((milestone) => milestone.status !== 'accepted');
  return milestoneStartOrder(live).at(-1) ?? null;
}
