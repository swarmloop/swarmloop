import { milestoneWorkDone } from '../../../../contract/steps/milestone-work';
import type { BacklogWriters, Facts } from '../../../../history/backlog/writers';

/** Every milestone number a turn was shown with `milestone-ready`, and the one ask that follows a turn's answer that did nothing for one. */
export class ReadyMilestones {
  private readonly shown = new Set<number>();
  private asked = false;

  /** Notes the milestones the given events say are ready; the numbers that were not shown before. */
  show(events: { kind: string; facts: Facts }[]): number[] {
    const fresh = events
      .filter((event) => event.kind === 'milestone-ready')
      .map((event) => Number(event.facts.milestone))
      .filter((number, index, all) => !this.shown.has(number) && all.indexOf(number) === index);
    for (const number of fresh) this.shown.add(number);
    return fresh;
  }

  /** The milestones shown that are still active with all their work done, read through `writers`; nothing is read when none was shown. */
  async waiting(writers: Pick<BacklogWriters, 'milestones' | 'tasks'>, backlogId: number): Promise<number[]> {
    if (this.shown.size === 0) return [];
    const milestones = await writers.milestones(backlogId);
    const candidates = milestones.filter(
      (milestone) => milestone.status === 'active' && this.shown.has(milestone.number),
    );
    if (candidates.length === 0) return [];
    const tasks = await writers.tasks(backlogId);
    return candidates
      .filter((milestone) => milestoneWorkDone(tasks.filter((task) => task.milestoneId === milestone.id)))
      .map((milestone) => milestone.number);
  }

  /** The line that asks the planner once more, or none: it is made once in a turn, and only while a milestone waits. */
  async ask(writers: Pick<BacklogWriters, 'milestones' | 'tasks'>, backlogId: number): Promise<string[]> {
    if (this.asked) return [];
    const waiting = await this.waiting(writers, backlogId);
    if (waiting.length === 0) return [];
    this.asked = true;
    const names = waiting.map((number) => `milestone ${number}`).join(', ');
    return [`the answer neither accepted ${names} nor added work to it, and all its tasks are done`];
  }
}

/** The chat line for a milestone that still waits after the turn: its tasks are done and the planner did neither. */
export function waitsLine(number: number): string {
  return `Milestone ${number} waits: all its tasks are done, and the planner neither accepted it nor added work to it. Send the planner a message to move it.`;
}
