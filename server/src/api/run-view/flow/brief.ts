import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { BacklogEventRecord } from '../../../history/backlog/writers';
import type { RunBrief } from '../../../contract/views/run-brief';
import { PLANNER_VIA } from '../../../contract/backlog/backlog';
import { isPlanned } from '../../../contract/states/planned';
import { storedState } from '../../../history/run-state';

/** The document kind a later instruction is stored under, with its step after the colon. */
const INSTRUCTIONS_PREFIX = 'instructions:';

/** How many newest events of a backlog are read to find the planner's last change of a task. */
export const PLANNER_CHANGE_EVENTS = 200;

interface BriefSources {
  run: RunEntity;
  documents: DocumentEntity[];
  /** The name of the run's backlog; absent when the run is no backlog task. */
  backlog: string | undefined;
  /** The newest events of the run's backlog first; only needed while the run is planned. */
  events: BacklogEventRecord[];
}

/** Takes the later instructions off the tail of the prompt, newest first, as `joinPrompt` joined them. */
function startedWith(prompt: string, instructions: readonly string[]): string {
  return [...instructions].reverse().reduce((text, instruction) => {
    const tail = `\n\n${instruction}`;
    return text.endsWith(tail) ? text.slice(0, -tail.length) : text;
  }, prompt);
}

/**
 * The planner's change of the description, while it is the task's newest change of it: a person's change after it
 * replaces it, so a diff and an Undo never cover text the planner did not write.
 */
function plannerChange(run: RunEntity, events: readonly BacklogEventRecord[]): RunBrief['plannerChange'] {
  const latest = events.find(
    (item) => item.facts.action === 'change task' && item.facts.task === run.taskId && item.facts.before !== undefined,
  );
  if (latest?.facts.via !== PLANNER_VIA) return null;
  // A change recorded before the event kept what it wrote is the newest change, so the prompt is what it wrote.
  return { before: latest.facts.before, after: latest.facts.after ?? run.prompt ?? '', at: latest.createdAt };
}

/** The brief of a run: its prompt as it started, the instructions added later, and for a planned task the planner's last change. */
export function briefOf({ run, documents, backlog, events }: BriefSources): RunBrief {
  const { state, reason } = storedState(run);
  const planned = isPlanned(state, reason);
  const prompt = run.prompt ?? '';
  const later = documents.filter((document) => document.kind.startsWith(INSTRUCTIONS_PREFIX));
  const isTask = backlog !== undefined && run.taskId !== null;
  return {
    text: planned
      ? prompt
      : startedWith(
          prompt,
          later.map((document) => document.body),
        ),
    planned,
    instructions: later.map((document) => ({
      text: document.body,
      at: document.createdAt,
      by: document.path || null,
    })),
    task: isTask ? { backlog, slug: run.taskId as string, revision: run.taskRevision } : null,
    plannerChange: planned && isTask ? plannerChange(run, events) : null,
  };
}
