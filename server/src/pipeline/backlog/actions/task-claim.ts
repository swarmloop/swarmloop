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

/** The refusal for the first of the claims whose task is gone or no longer at the revision expected, from one read of them. */
async function refuseFirstChanged(
  writers: BacklogWriters,
  claims: { task: BacklogTaskRecord; expected: number }[],
): Promise<never> {
  const stored = await writers.tasksById(
    claims[0].task.backlogId,
    claims.map(({ task }) => task.id as number),
  );
  const changed =
    claims.find(({ task, expected }) => {
      const current = stored.find(({ id }) => id === task.id);
      return current === undefined || (current.revision ?? 0) !== expected;
    }) ?? claims[0];
  return refuseWith(
    writers,
    changed.task,
    stored.find(({ id }) => id === changed.task.id),
  );
}

type Claim = { task: BacklogTaskRecord; expected: number };

/**
 * The one hold: keeps every task at the revision it was read at, in one write (`BacklogWriters.holdTasks`), or refuses
 * with the first task that changed since, as it is now. Then it checks the remade columns, under the row lock and before
 * any revision moves, so a refused write changes nothing.
 */
async function holdAllOrRefuse(writers: BacklogWriters, claims: Claim[]): Promise<void> {
  const held = await writers.holdTasks(
    claims.map(({ task, expected }) => ({ id: task.id as number, expectedRevision: expected })),
  );
  if (held.length < claims.length) await refuseFirstChanged(writers, claims);
  await refuseRemade(
    writers,
    claims.map(({ task }) => task),
  );
}

/**
 * For a person's or a planner's change of the tasks themselves (changeTask, deleteTask, dropItem, moveItem, a deleted
 * milestone): moves each task from the revision a change read to the next one, or refuses with the first task that
 * changed since, as it is now, also when a remake wrote it since. It holds the tasks as a remake does, so a refused
 * change writes nothing, in a planner turn's one transaction as in a person's. The one write that moves the revisions is
 * `BacklogWriters.claimTasks`; a refused change is never applied again on the new record.
 */
export async function claimAllOrRefuse(writers: BacklogWriters, claims: Claim[]): Promise<void> {
  for (const { expected } of claims) {
    if (!Number.isInteger(expected) || expected < 0) {
      throw new BadRequestException('the revision of a task is a whole number, 0 or more');
    }
  }
  await holdAllOrRefuse(writers, claims);
  // The holds keep the rows locked to the end of the transaction, so the claim cannot miss.
  await writers.claimTasks(claims.map(({ task, expected }) => ({ id: task.id as number, expectedRevision: expected })));
}

/** `claimAllOrRefuse` for one task. */
export function claimOrRefuse(writers: BacklogWriters, task: BacklogTaskRecord, expected: number): Promise<void> {
  return claimAllOrRefuse(writers, [{ task, expected }]);
}

/**
 * For the server's remakes (renumbered places, remade chain edges, an epic's grown files): lets the write of the tasks
 * go on only when each is unchanged since `read` it, and keeps its revision, or refuses as `claimOrRefuse` does.
 */
export function holdOrRefuse(writers: BacklogWriters, read: BacklogTaskRecord[]): Promise<void> {
  return holdAllOrRefuse(
    writers,
    read.map((task) => ({ task, expected: task.revision ?? 0 })),
  );
}
