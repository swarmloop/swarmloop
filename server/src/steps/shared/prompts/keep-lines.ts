import type { Subtask } from '../../../contract/steps/subtask';

/** One capability of a split plan that must keep working, and the tasks that touch it. */
export interface KeepLine {
  capability: string;
  /** The test that proves it, or `new <test>` when the first named task writes it. */
  proof: string;
  tasks: string[];
}

/** Every defect of the keep lines of a split answer: a line that names no task, or a task that is not in the list. */
export function keepErrors(lines: KeepLine[], taskIds: string[]): string[] {
  return lines.flatMap((line) => {
    if (line.tasks.length === 0) {
      return [`keep line names no task: ${line.capability}`];
    }
    return line.tasks
      .filter((id) => !taskIds.includes(id))
      .map((id) => `keep line names unknown task ${id}: ${line.capability}`);
  });
}

/**
 * The keep lines brought in line with a changed task list. A line keeps the ids that are still in `after`. A line left
 * with no id takes the tasks of `after` that cover a requirement of a task it named in `before`. A line that no task
 * can carry goes: it is returned in `gone` with the ids it had. A line whose ids all stay is returned as given.
 */
export function keepAfter(
  lines: KeepLine[],
  before: Pick<Subtask, 'id' | 'covers'>[],
  after: Pick<Subtask, 'id' | 'covers'>[],
): { keep: KeepLine[]; gone: KeepLine[] } {
  const stays = (id: string): boolean => after.some((task) => task.id === id);
  const keep: KeepLine[] = [];
  const gone: KeepLine[] = [];
  for (const line of lines) {
    const tasks = line.tasks.filter(stays);
    if (tasks.length === line.tasks.length) {
      keep.push(line);
      continue;
    }
    const covered = new Set(before.filter((task) => line.tasks.includes(task.id)).flatMap((task) => task.covers ?? []));
    const carriers = after.filter((task) => task.covers?.some((id) => covered.has(id))).map((task) => task.id);
    const moved = tasks.length > 0 ? tasks : carriers;
    if (moved.length > 0) {
      keep.push({ ...line, tasks: moved });
    } else {
      gone.push(line);
    }
  }
  return { keep, gone };
}

/** A keep line as a plan item: the capability and its proof test. */
export function keepLineText(line: KeepLine): string {
  return `${line.capability} - proof: ${line.proof}`;
}

/** Why a keep line that `keepAfter` returned in `gone` goes. */
export function keepGoneReason(line: KeepLine): string {
  return `Kept capability "${line.capability}" goes: its tasks were dropped and no task left covers their requirements`;
}

/** The lines that name one task. */
export function keepFor(lines: KeepLine[], taskId: string): KeepLine[] {
  return lines.filter((line) => line.tasks.includes(taskId));
}

/** One bullet per line: the capability and its proof test. */
export function renderKeep(lines: KeepLine[]): string {
  return lines.map((line) => `- ${line.capability} (proof: ${line.proof})`).join('\n');
}
