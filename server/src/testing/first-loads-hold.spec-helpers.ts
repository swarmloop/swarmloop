import { RouteReads } from './route-reads.spec-helpers';
import { BACKLOG } from './live-pages-scenario.spec-helpers';
import { shownBacklogs } from './shown-backlog.spec-helpers';
import type { TestApp } from './test-app';

/** The names a first load must not hold: what a person opens on a page reads it when it opens. */
const OPENED_ON_DEMAND = ['description', 'decisions', 'subtasks', 'subtaskLines', 'brief', 'briefHead', 'prompt'];

/** A value that holds something to show: a figure called `subtasks` is a count, not a subtask line. */
function isContent(value: unknown): boolean {
  return typeof value === 'string' ? value !== '' : typeof value === 'object' && value !== null;
}

function namesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(namesIn);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, inner]) => [...(isContent(inner) ? [name] : []), ...namesIn(inner)]);
}

/** What a first load holds that a page shows only when it opens: a description, a decision, a subtask line or a brief. */
function openedOnDemand(answer: unknown): string[] {
  const text = JSON.stringify(answer);
  const found = namesIn(answer).filter((name) => OPENED_ON_DEMAND.includes(name));
  // A run's name is the first line of its task's description; the lines after it are the description.
  if (/Line [1-9]\d* of /.test(text)) found.push('a task description');
  if (text.includes('Use the shop vocabulary')) found.push('a decision');
  if (/"Task [ab]"/.test(text)) found.push('a subtask line');
  if (text.includes('"parentKey"')) found.push('a subtask row');
  return [...new Set(found)];
}

/**
 * What the first load of each page that opens things on demand holds of them: the backlog page and its chat, the
 * backlogs list, Done lately and the run lists. The Overview and Stats show running epics and figures of their own.
 */
export async function firstLoadsHold(app: TestApp): Promise<Record<string, string[]>> {
  const reads = new RouteReads(app);
  const [backlog, chat, list, done, active, all] = await Promise.all([
    reads.json(`/backlogs/${BACKLOG}`),
    reads.json(`/backlogs/${BACKLOG}/messages`),
    shownBacklogs(reads),
    reads.json('/overview/done'),
    reads.json('/runs?part=active&q='),
    reads.json('/runs?part=all&q='),
  ]);
  const loads = { backlog, chat, list, done, active, all };
  return Object.fromEntries(Object.entries(loads).map(([name, answer]) => [name, openedOnDemand(answer)]));
}
