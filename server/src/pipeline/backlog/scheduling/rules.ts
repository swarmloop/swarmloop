import { BadRequestException, ConflictException } from '@nestjs/common';
import type { MergeMode, MilestoneStatus, RequirementStatus } from '../../../contract/backlog/backlog';
import { milestoneWorkDone } from '../../../contract/steps/milestone-work';
import { settled, type Subtask } from '../../../contract/steps/subtask';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MERGE_MODES: MergeMode[] = ['green', 'ok'];

const TRANSITIONS: Record<MilestoneStatus, MilestoneStatus[]> = {
  proposed: ['queued', 'active'],
  queued: ['active'],
  active: ['accepted', 'queued'],
  accepted: [],
};

export function checkBacklogName(name: unknown): string {
  if (typeof name !== 'string' || !NAME.test(name)) {
    throw new BadRequestException('a backlog name is letters, digits, dots, dashes and underscores, up to 64');
  }
  return name;
}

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

export function checkMergeMode(mode: unknown): MergeMode {
  if (!MERGE_MODES.includes(mode as MergeMode)) {
    throw new BadRequestException(`the merge mode is one of: ${MERGE_MODES.join(', ')}`);
  }
  return mode as MergeMode;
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
export function checkWorkDone(
  number: number,
  tasks: Pick<Subtask, 'status'>[],
  requirements: { status: RequirementStatus }[],
): void {
  if (milestoneWorkDone(tasks, requirements)) return;
  const unsettled = tasks.filter((task) => !settled(task)).length;
  const open = requirements.filter((requirement) => requirement.status !== 'closed').length;
  const left = [
    unsettled > 0 ? `${unsettled} ${unsettled === 1 ? 'task is' : 'tasks are'} not merged or skipped` : '',
    open > 0 ? `${open} ${open === 1 ? 'requirement is' : 'requirements are'} open` : '',
  ].filter((part) => part !== '');
  throw new ConflictException(
    `M${number} is not done: ${left.length > 0 ? left.join(', ') : 'it has no tasks and no requirements'}`,
  );
}

export function nextMilestoneNumber(numbers: number[]): number {
  return Math.max(0, ...numbers) + 1;
}

/** The refs of new requirements of a milestone: one past the highest taken, never reused. */
export function nextRequirementRefs(milestone: number, taken: string[], count: number): string[] {
  const prefix = `M${milestone}.R`;
  const highest = taken
    .filter((ref) => ref.startsWith(prefix))
    .map((ref) => Number(ref.slice(prefix.length)))
    .filter((index) => Number.isInteger(index))
    .reduce((top, index) => Math.max(top, index), 0);
  return Array.from({ length: count }, (_, index) => `${prefix}${highest + index + 1}`);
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

/** The last milestone of the chain that starts at `start` and follows each queued milestone to the one queued behind it. */
function endOfChain(start: QueuedMilestone, milestones: QueuedMilestone[]): number {
  let end = start.id;
  for (let step = 0; step < milestones.length; step += 1) {
    const next = milestones.find((other) => other.status === 'queued' && other.queuedAfterId === end);
    if (next === undefined) break;
    end = next.id;
  }
  return end;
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

/**
 * The one queue rule. With no active milestone the first chosen one, in its stored order (see `orderByQueue`), becomes active and the other chosen ones queue in a chain behind it.
 * With an active milestone every chosen one queues, in that order, behind the last milestone of the chain that starts at the active one.
 * Every move goes through `checkTransition`, so a chosen milestone that cannot make the move is refused.
 */
export function queueMilestones(chosen: QueuedMilestone[], milestones: QueuedMilestone[]): MilestoneMove[] {
  const ordered = orderByQueue(chosen);
  const taken = new Set(ordered.map((milestone) => milestone.id));
  const active = milestones
    .filter((milestone) => milestone.status === 'active' && !taken.has(milestone.id))
    .sort((left, right) => left.number - right.number)[0];
  const moves: MilestoneMove[] = [];
  let before: number;
  if (active === undefined) {
    const [first, ...rest] = ordered;
    if (first === undefined) return moves;
    moves.push({ id: first.id, status: checkTransition(first.status, 'active'), queuedAfterId: null });
    before = first.id;
    ordered.splice(0, ordered.length, ...rest);
  } else {
    before = endOfChain(active, milestones);
  }
  for (const milestone of ordered) {
    moves.push({ id: milestone.id, status: checkTransition(milestone.status, 'queued'), queuedAfterId: before });
    before = milestone.id;
  }
  return moves;
}

/**
 * With more than one active milestone the result is one chain. The lowest-numbered active milestone stays active and keeps its own chain.
 * Each later active milestone, in number order, queues behind the end of the chain so far, followed by its own existing chain in its existing order.
 * Every move goes through `checkTransition`; a milestone already in the right place gets no move.
 */
export function repairActiveMilestones(milestones: QueuedMilestone[]): MilestoneMove[] {
  const [first, ...later] = milestones
    .filter((milestone) => milestone.status === 'active')
    .sort((a, b) => a.number - b.number);
  if (first === undefined) return [];
  let end = endOfChain(first, milestones);
  const moves: MilestoneMove[] = [];
  for (const milestone of later) {
    moves.push({ id: milestone.id, status: checkTransition(milestone.status, 'queued'), queuedAfterId: end });
    end = endOfChain(milestone, milestones);
  }
  return moves;
}

/**
 * The ids of the milestones in the order they start in: each active milestone, lowest number first, followed by the
 * chain queued behind it, then every other milestone by number.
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
  for (const milestone of byNumber) if (!order.includes(milestone.id)) order.push(milestone.id);
  return order;
}
