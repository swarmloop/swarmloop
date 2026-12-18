import { randomUUID } from 'crypto';

/**
 * The key under which the files of a backlog task are kept, for as long as the task lives. It is never a run's key: the
 * start copies the files into the run. The dots keep it out of every run key pattern, so no run can be started with it
 * and reach these files.
 */
export function taskFilesKey(backlogId: number): string {
  return `backlog.${backlogId}.task.${randomUUID()}`;
}
