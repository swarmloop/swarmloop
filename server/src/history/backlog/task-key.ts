/** The owner key under which the files of a backlog task are kept until its run starts. */
export function backlogTaskKey(taskId: number): string {
  return `backlog-task-${taskId}`;
}
