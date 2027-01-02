import type { AttachmentRef } from '../../../../contract/documents/attachments';
import { settled } from '../../../../contract/steps/subtask';
import type { DecisionState, RepositoryState, TaskState, TurnState } from './turn-state';

export const NONE = 'none';

/** Where the brief of a task that has not started is read in the sandbox. */
export function briefPath(slug: string): string {
  return `/work/brief/tasks/${slug}.md`;
}

/** Where the person's messages of a milestone are read in the sandbox. */
export function milestoneMessagesPath(number: number): string {
  return `/work/brief/milestone-${number}-messages.md`;
}

/** Whether the task has a brief file: only a task that has not started may still change its brief. */
export function hasBriefFile(task: Pick<TaskState, 'runKey' | 'status'>): boolean {
  return task.runKey === null && !settled(task);
}

/** Every task of the state: the active milestone's, the planned milestones' and those that belong to none. */
export function allTasks(state: TurnState): TaskState[] {
  const milestones = [...(state.active ? [state.active] : []), ...state.planned];
  return [...milestones.flatMap((milestone) => milestone.tasks), ...state.items];
}

function list(values: string[]): string {
  return values.length > 0 ? values.join(', ') : NONE;
}

/** The pictures the task's run drew and got approved, each by the id a change names it with; no line when there are none. */
function pictureLine(pictures: TaskState['pictures']): string[] {
  if (pictures.length === 0) return [];
  const shown = pictures.map(({ id, page, state, scheme }) => {
    const place = state === undefined ? page : `${page}, ${state}`;
    return `${id} (${place}, ${scheme})`;
  });
  return [`    pictures: ${shown.join(', ')}`];
}

/** One task: its status and run, what it waits for, and its subtasks. A task that has not started also names the file of its brief. A settled task is its head line and its pictures. */
export function taskText(task: TaskState): string {
  const head = `- ${task.slug} [${task.status}] revision ${task.revision}${task.runKey === null ? '' : ` run ${task.runKey}`}: ${task.title}`;
  if (settled(task)) return [head, ...pictureLine(task.pictures)].join('\n');
  const lines = [
    head,
    `    repositories: ${list(task.repositories)}; depends: ${list(task.depends)}`,
    `    files: ${list(task.files)}`,
  ];
  if (task.attachments.length > 0) lines.push(`    attachments: ${fileList(task.attachments)}`);
  lines.push(...pictureLine(task.pictures));
  if (task.fixesMain !== null) lines.push(`    fixes the main of ${task.fixesMain}`);
  if (task.tunesChecks !== null) lines.push(`    tunes the checks and CI of ${task.tunesChecks}`);
  if (task.wait) lines.push(`    waits: ${task.wait}`);
  if (task.reason) lines.push(`    reason: ${task.reason}`);
  for (const subtask of task.subtasks) {
    lines.push(
      `    subtask ${subtask.id} [${subtask.status}]: ${subtask.title}; depends: ${list(subtask.depends)}; files: ${list(subtask.files)}`,
    );
  }
  if (hasBriefFile(task)) {
    lines.push(`    brief: ${task.description.length} characters in ${briefPath(task.slug)}`);
  }
  return lines.join('\n');
}

export function tasksText(tasks: TaskState[]): string {
  return tasks.length > 0 ? tasks.map(taskText).join('\n') : NONE;
}

type MilestoneOf = NonNullable<TurnState['active']>;

/** Each repository with its address and the commit of its main branch, and `read only` when the backlog marks it so; `none` when the backlog has none. */
function repositoriesText(repositories: RepositoryState[], readOnly: string[]): string {
  if (repositories.length === 0) return 'repositories: none';
  const lines = repositories.map(
    ({ name, address, commit }) =>
      `- ${name}: ${address ?? 'no address'}, main ${commit}${readOnly.includes(name) ? ', read only' : ''}`,
  );
  return ['repositories:', ...lines].join('\n');
}

export function backlogText(backlog: TurnState['backlog']): string {
  return [
    `name: ${backlog.name}`,
    repositoriesText(backlog.repositories, backlog.readOnly),
    `merge mode: ${backlog.mergeMode === 'green' ? 'a task merges when its checks are green' : 'a task waits for the owner to say it may merge'}`,
    backlog.paused ? 'the backlog is paused' : 'the backlog is running',
  ].join('\n');
}

export function milestoneHead(milestone: MilestoneOf): string {
  return `M${milestone.number} ${milestone.title} (${milestone.status}): ${milestone.goal}`;
}

/** A decision line that holds: its id, who said it, and until when it holds. */
export function decisionText(decision: DecisionState): string {
  const until = decision.milestone === null ? 'until replaced' : `until M${decision.milestone} is accepted`;
  return `- #${decision.id}, said by ${decision.who}, ${until}: ${decision.text}`;
}

/** The old decision lines still open: how many, the newest id, and the file that holds them all. */
export function oldDecisionsText(old: { count: number; last: number | null }): string {
  return `${old.count} old decision lines are still open; the newest is #${old.last}. All of them are in /work/brief/old-decisions.md.`;
}

export function milestoneText(milestone: MilestoneOf): string {
  return [milestoneHead(milestone), 'Tasks:', tasksText(milestone.tasks)].join('\n');
}

/** Files by the id a task action names them with, and their names. */
function fileList(files: AttachmentRef[]): string {
  return files.map(({ id, name }) => `${id} ${name}`).join(', ');
}

export function messageText(message: {
  id: number;
  author: string;
  at: string;
  text: string;
  attachments: AttachmentRef[];
}): string {
  const files = message.attachments.length > 0 ? ` [files sent: ${fileList(message.attachments)}]` : '';
  return `#${message.id} ${message.author} (${message.at}): ${message.text}${files}`;
}

/** A stored message as its planner line: the same words whether the brief, the follow-up or a milestone's file writes it. */
export function storedMessageText(message: {
  id?: number;
  author: string;
  createdAt: string;
  text: string;
  attachments: AttachmentRef[];
}): string {
  return messageText({
    id: message.id as number,
    author: message.author,
    at: message.createdAt,
    text: message.text,
    attachments: message.attachments,
  });
}

export function eventText(event: TurnState['events'][number]): string {
  const facts = Object.entries(event.facts).map(
    ([name, value]) => `    ${name}: ${value.replaceAll('\n', '\n      ')}`,
  );
  return [`- ${event.kind.replaceAll('-', ' ')} at ${event.at}`, ...facts].join('\n');
}
