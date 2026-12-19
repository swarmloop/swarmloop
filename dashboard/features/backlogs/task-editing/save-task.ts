import type { BacklogTaskDetail, BacklogView } from '@contract/backlog/backlog';
import type { ChangeTaskBody } from '@contract/commands/backlog-actions';
import { addBacklogTasks } from '../../../lib/endpoints/backlog-endpoints';
import { taskSlug } from './task-slug';

type Task = BacklogView['tasks'][number];
type Fields = Required<
  Pick<ChangeTaskBody, 'title' | 'description' | 'repositories' | 'depends' | 'files' | 'milestone'>
>;

/** The changed fields of an edit, only. */
function changes(task: Task, detail: BacklogTaskDetail, next: Fields): ChangeTaskBody {
  const body: ChangeTaskBody = {};
  if (next.title !== task.title) body.title = next.title;
  if (next.description !== detail.description) body.description = next.description;
  if (next.repositories.join('\n') !== task.repositories.join('\n')) body.repositories = next.repositories;
  if (next.depends.join('\n') !== task.depends.join('\n')) body.depends = next.depends;
  if (next.files.join('\n') !== task.files.join('\n')) body.files = next.files;
  if (next.milestone !== task.milestone) body.milestone = next.milestone;
  return body;
}

/**
 * Saves the fields of the task editor: a new task is added; an opened task is changed through `change` (the dialog's
 * revision) with its changed fields only. With `onUnchanged` given and no field changed, nothing is written and it
 * is called instead. Answers whether the save wrote; a refusal is thrown.
 */
export async function saveTask({
  view,
  opened,
  detail,
  next,
  change,
  onView,
  onUnchanged,
}: {
  view: BacklogView;
  opened: Task | undefined;
  detail: BacklogTaskDetail | undefined;
  next: Fields;
  change: (body: ChangeTaskBody) => Promise<void>;
  onView: (view: BacklogView) => void;
  onUnchanged?: () => void;
}): Promise<boolean> {
  if (!opened || !detail) {
    const id = taskSlug(
      next.title,
      view.tasks.map((item) => item.slug),
    );
    onView(await addBacklogTasks(view.name, [{ id, ...next }]));
    return true;
  }
  const body = changes(opened, detail, next);
  if (onUnchanged && Object.keys(body).length === 0) {
    onUnchanged();
    return false;
  }
  await change(body);
  return true;
}
