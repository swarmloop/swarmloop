import { createHash } from 'crypto';
import { allTasks, backlogText, hasBriefFile, milestoneHead, requirementText, taskText } from './turn-lines';
import type { DecisionState, TaskState, TurnState } from './turn-state';

/** What the chat has seen of the backlog: one line per backlog, milestone, requirement and task, the hash of each brief, and the ids of the decision lines that held. */
interface SeenState {
  lines: Record<string, string>;
  briefs: Record<string, string>;
  decisions: number[];
}

/** What changed in the database since the chat saw a state. */
export interface StateChanges {
  /** The lines that are new or changed, with their current text. */
  changed: { key: string; text: string }[];
  /** The keys that are no longer in the backlog. */
  gone: string[];
  /** The tasks whose brief changed since the chat saw it. */
  briefs: string[];
  /** The decision lines that hold and the chat has not seen, oldest first. */
  decisions: DecisionState[];
  /** The ids of the decision lines the chat saw holding that no longer hold: they ended. */
  ended: number[];
}

function briefHash(task: TaskState): string {
  return createHash('sha1').update(task.description).digest('hex').slice(0, 12);
}

/** The state lines of a turn, keyed `backlog`, `milestone:<n>`, `requirement:<ref>` and `task:<slug>`, written as the brief writes them. */
export function stateLinesOf(state: TurnState): Record<string, string> {
  const lines: Record<string, string> = { backlog: backlogText(state.backlog) };
  for (const milestone of [...(state.active ? [state.active] : []), ...state.planned]) {
    lines[`milestone:${milestone.number}`] = milestoneHead(milestone);
    for (const requirement of milestone.requirements)
      lines[`requirement:${requirement.ref}`] = requirementText(requirement);
  }
  for (const task of allTasks(state)) lines[`task:${task.slug}`] = taskText(task);
  return lines;
}

function briefsOf(state: TurnState): Record<string, string> {
  return Object.fromEntries(
    allTasks(state)
      .filter(hasBriefFile)
      .map((task) => [task.slug, briefHash(task)]),
  );
}

/** The seen state to store once the chat has answered this turn. */
export function encodeSeen(state: TurnState): string {
  const seen: SeenState = {
    lines: stateLinesOf(state),
    briefs: briefsOf(state),
    decisions: state.decisions.map((item) => item.id),
  };
  return JSON.stringify(seen);
}

function isTextMap(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === 'string')
  );
}

function isIdList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

/** A stored seen state; an unreadable one, or one of an older shape, counts as none. */
export function decodeSeen(text: string | null): SeenState | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { lines, briefs, decisions } = value as Record<string, unknown>;
    if (!isTextMap(lines) || !isTextMap(briefs) || !isIdList(decisions)) return null;
    return { lines, briefs, decisions };
  } catch {
    return null;
  }
}

/** What is new or changed in the state since the chat saw `seen`. */
export function diffSeen(seen: SeenState, state: TurnState): StateChanges {
  const lines = stateLinesOf(state);
  const briefs = briefsOf(state);
  const seenDecisions = new Set(seen.decisions);
  const holding = new Set(state.decisions.map((item) => item.id));
  return {
    changed: Object.entries(lines)
      .filter(([key, text]) => seen.lines[key] !== text)
      .map(([key, text]) => ({ key, text })),
    gone: Object.keys(seen.lines).filter((key) => !(key in lines)),
    briefs: Object.entries(briefs)
      .filter(([slug, hash]) => Object.hasOwn(seen.briefs, slug) && seen.briefs[slug] !== hash)
      .map(([slug]) => slug),
    decisions: state.decisions.filter((item) => !seenDecisions.has(item.id)),
    ended: seen.decisions.filter((id) => !holding.has(id)),
  };
}
