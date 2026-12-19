import type { DocumentEntity, RunEntity } from '../../../history/entities';
import type { BacklogEventRecord } from '../../../history/backlog/writers';
import type { RunBrief, RunBriefView } from '../../../contract/views/run-brief';
import { requirementsView } from '../../../contract/documents/requirements-view';
import { readPlanChat, type PlanRevision } from '../../../contract/backlog/plan-chat';
import { parseSubtasks, SUBTASKS_KIND } from '../../../contract/steps/subtask';
import { ARTIFACTS } from '../../../steps/contract/artifacts';
import { latest } from '../status';
import { decisionsOf } from '../visits/documents';
import { PLANNER_VIA } from '../../../contract/backlog/backlog';
import { isPlanned } from '../../../contract/states/planned';
import { storedState } from '../../../history/run-state';

/** The document kind a later instruction is stored under, with its step after the colon. */
export const INSTRUCTIONS_PREFIX = 'instructions:';

interface BriefSources {
  run: RunEntity;
  documents: DocumentEntity[];
  /** The name of the run's backlog; absent when the run is no backlog task. */
  backlog: string | undefined;
  /** The task's newest change of its description; only needed while the run is planned. */
  change: BacklogEventRecord | null;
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
function plannerChange(run: RunEntity, change: BacklogEventRecord | null): RunBrief['plannerChange'] {
  if (change?.facts.via !== PLANNER_VIA) return null;
  // A change recorded before the event kept what it wrote is the newest change, so the prompt is what it wrote.
  return { before: change.facts.before, after: change.facts.after ?? run.prompt ?? '', at: change.createdAt };
}

/** The brief of a run: its prompt as it started, the instructions added later, and for a planned task the planner's last change. */
export function briefOf({ run, documents, backlog, change }: BriefSources): RunBrief {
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
      by: document.author ?? null,
    })),
    task: isTask ? { backlog, slug: run.taskId as string, revision: run.taskRevision } : null,
    plannerChange: planned && isTask ? plannerChange(run, change) : null,
  };
}

/** The kinds of document, the latest of each, that the plan and the decisions of the brief view are read from. */
export const BRIEF_VIEW_KINDS: readonly string[] = ['requirements', 'contract', SUBTASKS_KIND, ARTIFACTS.planChat.kind];

/** The newest revision of a plan chat: the one with the highest version. */
export function latestRevision(planChat: string | null): PlanRevision | null {
  return readPlanChat(planChat).revisions.reduce<PlanRevision | null>(
    (newest, revision) => (newest === null || revision.version > newest.version ? revision : newest),
    null,
  );
}

/** The brief with the plan made of it, the plan's latest revision and, for an epic, the contract's decisions. */
export function briefViewOf(brief: RunBrief, documents: DocumentEntity[]): RunBriefView {
  const requirements = latest(documents, 'requirements');
  const tasks = parseSubtasks(latest(documents, SUBTASKS_KIND));
  return {
    brief,
    requirements: requirements === null ? null : requirementsView(requirements),
    planRevision: latestRevision(latest(documents, ARTIFACTS.planChat.kind)),
    decisions: tasks.length > 0 ? decisionsOf(latest(documents, 'contract'), tasks) : [],
  };
}
