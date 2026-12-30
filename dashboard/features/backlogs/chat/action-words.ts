import type { BacklogTaskName } from '@contract/backlog/backlog';

type Facts = Record<string, string>;

const PLAIN = 'a task';

/** The title of a task from its slug; a task that is gone is named plainly, never by its slug. */
function titleOf(tasks: readonly BacklogTaskName[], slug: string | undefined): string {
  const found = tasks.find((task) => task.slug === slug);
  return found ? `“${found.title}”` : PLAIN;
}

function titlesOf(tasks: readonly BacklogTaskName[], slugs: string | undefined): string {
  const list = (slugs ?? '').split(', ').filter((slug) => slug !== '');
  return list.length > 0 ? list.map((slug) => titleOf(tasks, slug)).join(', ') : 'tasks';
}

/** The sentence of an action on the backlog, its milestones, requirements, scope and decisions; undefined for another action. */
function backlogSentence(facts: Facts): string | undefined {
  switch (facts.action) {
    case 'create backlog':
      return 'created this backlog';
    case 'propose milestone':
      return `proposed milestone ${facts.milestone}`;
    case 'accept milestone':
      return `accepted milestone ${facts.milestone}`;
    case 'delete milestone':
      return `deleted milestone ${facts.milestone}`;
    case 'run milestone':
      return `started milestone ${facts.milestone}`;
    case 'run backlog':
      return `started the proposed milestones (${facts.milestones})`;
    case 'add requirements':
      return 'added requirements';
    case 'add repository':
      return `added the repository ${facts.repository}`;
    case 'set repository access':
      return `set ${facts.repository} to ${facts.access}`;
    case 'record decision':
      return 'recorded a decision';
    case 'end decision':
      return 'ended a decision';
    case 'pause':
      return 'paused the backlog';
    case 'unpause':
      return 'resumed the backlog';
    default:
      return undefined;
  }
}

/** The sentence of an action on a task, by its title; undefined for another action. */
function taskSentence(tasks: readonly BacklogTaskName[], facts: Facts): string | undefined {
  switch (facts.action) {
    case 'add tasks':
      return `added ${titlesOf(tasks, facts.tasks)}`;
    case 'change task':
      return `changed ${titleOf(tasks, facts.task)}`;
    case 'skip task':
      return `skipped ${titleOf(tasks, facts.task)}`;
    case 'merge task':
      return `merged ${titleOf(tasks, facts.task)}`;
    case 'run task now':
      return `ran ${titleOf(tasks, facts.task)} now`;
    case 'add item':
      return `added ${titleOf(tasks, facts.task)} to the backlog items`;
    case 'move item':
      return `moved ${titleOf(tasks, facts.task)} to milestone ${facts.milestone}`;
    case 'drop item':
    case 'delete task':
      return `deleted ${titleOf(tasks, facts.task)}`;
    default:
      return undefined;
  }
}

function sentenceFor(tasks: readonly BacklogTaskName[], facts: Facts): string {
  return backlogSentence(facts) ?? taskSentence(tasks, facts) ?? 'changed the backlog';
}

/** One plain sentence for a by-hand action of the backlog's events: who did what, with task titles in place of slugs. */
export function actionSentence(tasks: readonly BacklogTaskName[], facts: Facts): string {
  return `${facts.who ?? 'Someone'} ${sentenceFor(tasks, facts)}.`;
}
