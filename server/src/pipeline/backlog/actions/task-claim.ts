import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { BacklogTaskRecord, BacklogWriters } from '../../../history/backlog/writers';

function listText(label: string, values: string[]): string {
  return `${label}: ${values.length === 0 ? 'none' : values.join(', ')}`;
}

/** The task as it is now, in plain words and in full: a refused change decides again on it. */
async function currentText(writers: BacklogWriters, task: BacklogTaskRecord): Promise<string> {
  const milestone = (await writers.milestones(task.backlogId)).find(({ id }) => id === task.milestoneId);
  return [
    `${task.slug} changed since it was read: it is now revision ${task.revision ?? 0}`,
    `title: ${task.title}`,
    `description: ${task.description}`,
    listText('repositories', task.repositories),
    listText('covers', task.covers),
    listText('depends', task.depends),
    listText('files', task.files),
    listText('proof', task.proof),
    `milestone: ${milestone ? `M${milestone.number}` : 'none'}`,
  ].join('; ');
}

/** The refusal of a write that found the task changed, from the task as it is now: that it was deleted when none. */
async function refuseWith(
  writers: BacklogWriters,
  task: BacklogTaskRecord,
  current: BacklogTaskRecord | undefined,
): Promise<never> {
  if (current === undefined) throw new NotFoundException(`${task.slug} was deleted since it was read`);
  throw new ConflictException(await currentText(writers, current));
}

/** The refusal of a write whose hold missed: reads the task as it is now, or finds it deleted. */
async function refuse(writers: BacklogWriters, task: BacklogTaskRecord): Promise<never> {
  const [current] = await writers.tasksById(task.backlogId, [task.id as number]);
  return refuseWith(writers, task, current);
}

/** The columns the server's remakes write and keep the revision of: renumbered places, chain edges, grown files. */
function remadeColumns(task: BacklogTaskRecord): string {
  return JSON.stringify([task.position, task.depends, task.chained ?? [], task.files]);
}

/**
 * A remake keeps the revision, so the revision alone cannot tell a task a remake wrote since it was read. Called once
 * every task is held, which locks its row and is before the revision moves: refuses when a task is no longer as it was
 * read in the columns a remake writes, so a write built from the read never puts an older place, chain edges or files
 * over a remake. It reads only the tasks it checks.
 */
async function refuseRemade(writers: BacklogWriters, read: BacklogTaskRecord[]): Promise<void> {
  if (read.length === 0) return;
  const stored = await writers.tasksById(
    read[0].backlogId,
    read.map(({ id }) => id as number),
  );
  for (const task of read) {
    const current = stored.find(({ id }) => id === task.id);
    if (current === undefined || remadeColumns(current) !== remadeColumns(task))
      await refuseWith(writers, task, current);
  }
}

/**
 * For a person's or a planner's change of the task itself (changeTask, deleteTask, dropItem, moveItem): moves the task
 * from the revision a change read to the next one, or refuses with the task as it is now, also when a remake wrote it
 * since. It holds the task and checks the remade columns first, under the row lock and before the revision moves, so a
 * refused change writes nothing, in a planner turn's one transaction as in a person's. The one write that moves the
 * revision is `BacklogWriters.claimTask`; a refused change is never applied again on the new record.
 */
export async function claimOrRefuse(writers: BacklogWriters, task: BacklogTaskRecord, expected: number): Promise<void> {
  if (!Number.isInteger(expected) || expected < 0) {
    throw new BadRequestException('the revision of a task is a whole number, 0 or more');
  }
  await holdOrRefuse(writers, [{ ...task, revision: expected }]);
  // The hold keeps the row locked to the end of the transaction, so the claim cannot miss.
  await writers.claimTask(task.id as number, expected);
}

/**
 * For the server's remakes (renumbered places, remade chain edges, an epic's grown files): lets the write of the tasks
 * go on only when each is unchanged since `read` it, and keeps its revision, or refuses as `claimOrRefuse` does.
 */
export async function holdOrRefuse(writers: BacklogWriters, read: BacklogTaskRecord[]): Promise<void> {
  for (const task of read) {
    if (!(await writers.holdTask(task.id as number, task.revision ?? 0))) await refuse(writers, task);
  }
  await refuseRemade(writers, read);
}
