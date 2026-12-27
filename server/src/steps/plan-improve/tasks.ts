import type { Subtask } from '../../contract/steps/subtask';
import type { SplitFields } from '../../agent-result/definitions/plan/split-fields';
import { buildGraph, renderContract, startedTasks, type TaskGraph } from '../plan/tasks';
import { sameFile, type DocsLists } from '../shared/subtasks/file-overlap';

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

const OWNED = /^\S+ \(owner \S+\): /;

/** The entries of a stored contract: one per bullet, with the lines that follow it. Headings are not entries. */
function contractEntries(contract: string): string[] {
  const entries: string[] = [];
  let open = false;
  for (const line of contract.split('\n')) {
    if (line.startsWith('- ')) {
      entries.push(line.slice(2));
      open = true;
    } else if (open && line.trim() && /^\s/.test(line)) {
      entries[entries.length - 1] += ` ${line}`;
    } else {
      open = false;
    }
  }
  return entries;
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** The files are the same when each file of one list has a match in the other, read with the run's repositories (see `sameFile`). */
function sameFiles(stored: string[], given: string[], repos: string[]): boolean {
  const matched = (files: string[], others: string[]) =>
    files.every((file) => others.some((other) => sameFile(other, file, repos)));
  return matched(stored, given) && matched(given, stored);
}

/** What changed in a started task, in words for the agent; empty when it is as stored. */
function changes(stored: Subtask, given: SplitFields['tasks'][number], repos: string[]): string[] {
  return [
    ...(given.title !== stored.title ? ['title'] : []),
    ...(given.description !== stored.description ? ['description'] : []),
    ...(!sameFiles(stored.files, given.files, repos) ? ['files'] : []),
    ...(given.proof !== stored.proof ? ['proof'] : []),
    ...(!sameSet(given.depends, stored.depends) ? ['dependencies'] : []),
  ];
}

/**
 * The reasons a plan may not replace the stored graph: a started or merged task that is missing or changed, and a
 * decision of the stored contract that is gone. Tasks that did not start yet may change freely. A first plan has no
 * started task, so nothing is refused.
 */
export function addedTasksErrors(stored: Subtask[], contract: string, answer: SplitFields, repos: string[]): string[] {
  const started = startedTasks(stored);
  if (started.length === 0) return [];
  const errors = started.flatMap((task) => {
    const given = answer.tasks.find((candidate) => candidate.id === task.id);
    if (!given) return [`task ${task.id} already started and cannot be removed: keep it as it is`];
    const changed = changes(task, given, repos);
    return changed.length > 0 ? [`task ${task.id} already started and cannot be changed (${changed.join(', ')})`] : [];
  });
  const rendered = squash(renderContract(answer.contract));
  // A kept decision is found by its text: the answer may name its id or owner differently.
  const gone = contractEntries(contract)
    .map((entry) => entry.replace(OWNED, ''))
    .filter((entry) => !rendered.includes(squash(entry)));
  return [
    ...errors,
    ...gone.map((entry) => `the contract decision "${squash(entry)}" is already followed and cannot be removed`),
  ];
}

/** The graph with every started task as stored: its status, merge commits and note stay. New and waiting tasks are as planned. */
export function keepStored<T extends { tasks: Subtask[] }>(stored: Subtask[], graph: T): T {
  const started = new Map(startedTasks(stored).map((task) => [task.id, task]));
  return { ...graph, tasks: graph.tasks.map((task) => started.get(task.id) ?? task) };
}

/**
 * The answer with each started task's files as stored, so the chain of the graph reads the files the task has, whatever
 * spelling the answer gives them.
 */
function withStoredFiles(stored: Subtask[], answer: SplitFields): SplitFields {
  const started = new Map(startedTasks(stored).map((task) => [task.id, task]));
  return {
    ...answer,
    tasks: answer.tasks.map((task) => {
      const kept = started.get(task.id);
      return kept ? { ...task, files: kept.files } : task;
    }),
  };
}

/**
 * The graph a split answer makes over the stored tasks. A started task is as stored, counts as earlier than every planned
 * task and gains no dependency; a planned task chains by the files it shares, and a started task is found by its stored
 * files in any order the answer lists them.
 */
export function plannedGraph(stored: Subtask[], answer: SplitFields, docs: DocsLists): TaskGraph {
  const started = new Set(startedTasks(stored).map((task) => task.id));
  return keepStored(stored, buildGraph(withStoredFiles(stored, answer), docs, started));
}
