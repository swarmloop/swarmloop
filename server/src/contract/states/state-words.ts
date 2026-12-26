import { ERROR_CODES } from '../reasons/error-codes';
import { REASON, type StateIcon, type StateReason, type StateTone, type WaitOn } from '../reasons/reason-words';
import type { MergeOutcome, RunOutcome, RunState, SubtaskStatus } from './run-state';
import { heldByPlanner, waitOf } from './waits';

/** What a person reads of a run's state: the word, who acts next, the icon, and the longer text for the tooltip. */
export interface StateWord {
  word: string;
  tone: StateTone;
  icon: StateIcon;
  tip: string;
}

/** What a person reads of one state: the word, who acts next and the icon. */
interface WordShape {
  word: string;
  tone: StateTone;
  icon: StateIcon;
}

/** The word of each state. A waiting run reads by what it waits on, a done run by its outcome. */
export const STATE_WORDS: Readonly<Record<RunState, WordShape>> = {
  working: { word: 'Working', tone: 'working', icon: 'working' },
  waiting: { word: 'Waiting for you', tone: 'person', icon: 'person' },
  stopped: { word: 'Stopped', tone: 'neutral', icon: 'stopped' },
  done: { word: 'Done', tone: 'done', icon: 'ready' },
  failed: { word: 'Failed', tone: 'error', icon: 'failed' },
};

/** The word of a waiting run that waits on a thing other than a person. */
const WAIT_WORDS: Readonly<Record<Exclude<WaitOn, 'person' | 'place' | 'outside'>, WordShape>> = {
  run: { word: 'Waiting for subtasks', tone: 'working', icon: 'subtasks' },
  planner: { word: 'Waiting for the planner', tone: 'working', icon: 'working' },
  merge: { word: 'Ready to merge', tone: 'done', icon: 'ready' },
  backlog: { word: 'Waiting to start', tone: 'working', icon: 'pending' },
};

/** The word of a done run by how it ended. */
export const OUTCOME_WORDS: Readonly<Record<RunOutcome, WordShape>> = {
  merged: { word: 'Merged', tone: 'done', icon: 'merged' },
  closed: { word: 'Closed', tone: 'neutral', icon: 'closed' },
  skipped: { word: 'Skipped', tone: 'neutral', icon: 'skipped' },
};

/** The actor of a command the backlog planner gives, which a stopped run names as "Stopped by the backlog planner". */
export const BACKLOG_PLANNER_ACTOR = 'the backlog planner';

/** What a stopped run's reason says: who stopped it, what starts it again, and what stays. */
export function stoppedWords(by?: string | null): string {
  return `Stopped by ${by ?? 'a person'}. Only a person's Resume starts it again. Commits, pushes and merge requests stay: Stop is not a rollback.`;
}

/** What Resume does for a wait that a person is not the only one to end, by the row of its code. */
export function resumeEffect(code: unknown): string {
  const wait = waitOf(code);
  if (!wait) return 'Resume goes on from where the run stopped.';
  switch (wait.on) {
    case 'outside':
      return 'Resume starts the step again now instead of waiting for its next try.';
    case 'planner':
      return wait.end === 'person'
        ? 'Resume takes the run from its planner and starts the step again.'
        : 'Runs the agent again now on the same input, before its planner answers.';
    case 'place':
      return 'Resume starts the step now without waiting for a free place.';
    case 'run':
      return 'Resume starts the step again now instead of waiting for the other runs.';
    case 'merge':
      return 'Resume looks at the merge requests again now.';
    case 'backlog':
      return 'Resume starts the task now.';
    case 'person':
      return wait.end === 'person' ? 'Resume goes on from where the run stopped.' : 'Resume starts the step again now.';
  }
}

const QUEUED: WordShape = { word: 'Queued to merge into the epic', tone: 'working', icon: 'queued' };

/** How a task that has no run reads. Waiting for another task is the server's turn. */
const NOT_STARTED: Readonly<Record<SubtaskStatus, WordShape>> = {
  pending: { word: 'Waiting to start', tone: 'working', icon: 'pending' },
  waiting: { word: 'Waiting to start', tone: 'working', icon: 'pending' },
  blocked: { word: 'Blocked', tone: 'error', icon: 'failed' },
  skipped: OUTCOME_WORDS.skipped,
  merged: OUTCOME_WORDS.merged,
  green: QUEUED,
  running: STATE_WORDS.working,
};

/** Who and when, from the facts of one or more repositories: the latest time wins, each login is listed once. */
function endedTip(verb: string, facts: { by: string | null; at: string }[], time: (iso: string) => string): string {
  const logins = [...new Set(facts.flatMap((fact) => fact.by ?? []))];
  const latest = facts.map((fact) => fact.at).sort()[facts.length - 1];
  const when = latest ? time(latest) : '';
  return logins.length > 0 ? `${verb} by ${logins.join(', ')}${when ? `, ${when}` : ''}` : `${verb} ${when}`.trim();
}

function doneWord(
  outcome: RunOutcome | null,
  merge: MergeOutcome | undefined,
  time: (iso: string) => string,
): StateWord {
  if (outcome === 'closed' || (merge && 'closed' in merge)) {
    const tip = merge && 'closed' in merge ? endedTip('Closed', [merge.closed], time) : '';
    return { ...OUTCOME_WORDS.closed, tip };
  }
  if (outcome === 'skipped') return { ...OUTCOME_WORDS.skipped, tip: '' };
  const tip = merge && 'merged' in merge ? endedTip('Merged', Object.values(merge.merged), time) : '';
  return { ...OUTCOME_WORDS.merged, tip };
}

/** A waiting run that waits on something outside, by the time its wait names. */
function outsideWord(reason: StateReason, time: (iso: string) => string): WordShape {
  const resumesAt = reason.limit?.resumesAt;
  if (reason.code === ERROR_CODES.RUNTIME_LIMIT) {
    return { word: resumesAt ? `Paused until ${time(resumesAt)}` : 'Paused', tone: 'working', icon: 'paused' };
  }
  if (reason.code === ERROR_CODES.HOST_UNAVAILABLE) {
    // The next try is said in the sentence of the wait card, so the word names what the run waits for.
    return { word: 'Waiting for the host', tone: 'working', icon: 'working' };
  }
  const at = reason.retryAt;
  return { word: at ? `Retrying at ${time(at)}` : 'Retrying', tone: 'working', icon: 'retrying' };
}

/** The word of a waiting run, by the thing it waits on. */
function waitShape(reason: StateReason, wait: ReturnType<typeof waitOf>, time: (iso: string) => string): WordShape {
  const on = reason.on ?? wait?.on ?? 'person';
  switch (on) {
    case 'person':
      return STATE_WORDS.waiting;
    case 'outside':
      // A lost connection and a full disk end when a person fixes them: the run reads as waiting for that person.
      return wait?.end === 'connection' || wait?.end === 'disk' ? STATE_WORDS.waiting : outsideWord(reason, time);
    case 'place':
      return { word: reason.message, tone: 'working', icon: 'queued' };
    case 'merge':
    case 'run':
    case 'planner':
    case 'backlog':
      return WAIT_WORDS[on];
  }
}

/**
 * The word of a waiting run. A run that is idle, returned or queued is about to be worked on by the server: it reads as
 * working, though a person's Resume would start it.
 */
function waitingShape(reason: StateReason | null, time: (iso: string) => string): WordShape {
  if (!reason || reason.code === REASON.queued || reason.code === REASON.returned) return STATE_WORDS.working;
  const wait = waitOf(reason.code);
  if (wait?.end === 'main') return { word: reason.message, tone: 'working', icon: 'queued' };
  return waitShape(reason, wait, time);
}

function shapeOf(state: RunState, reason: StateReason | null, time: (iso: string) => string): WordShape {
  return state === 'waiting' ? waitingShape(reason, time) : STATE_WORDS[state];
}

/** The facts of a run's word that its state and reason do not hold. */
interface WordFacts {
  /** The run is a part of an epic: a part that waits to merge reads as queued to merge into the epic. */
  subtask?: boolean;
  /** How a done run ended. */
  outcome?: RunOutcome | null;
  merge?: MergeOutcome;
  mergeWait?: string;
}

/** The one place that turns a state into a word. `time` formats an ISO time: `contract/` has no formatter of its own. */
export function stateWord(
  state: RunState,
  reason: StateReason | null,
  facts: WordFacts,
  time: (iso: string) => string,
): StateWord {
  if (state === 'done') return doneWord(facts.outcome ?? null, facts.merge, time);
  const shape = shapeOf(state, reason, time);
  if (state === 'waiting' && facts.subtask && shape.icon === 'ready') return { ...QUEUED, tip: facts.mergeWait ?? '' };
  const explains =
    shape.tone === 'error' || shape.tone === 'person' || state === 'stopped' || heldByPlanner(state, reason);
  return { ...shape, tip: explains ? (reason?.message ?? '') : '' };
}

/** Whether a run reads `Waiting for you`: it waits for a person, not for something that ends by itself. */
export function needsPerson(state: RunState, reason: StateReason | null | undefined): boolean {
  return stateWord(state, reason ?? null, {}, (iso) => iso).tone === 'person';
}

/** The word of a task row: its run's word, the one the run list shows, or the not-started word when it has no run. */
export function taskStateWord(
  task: {
    status: SubtaskStatus;
    run?: { state: RunState; stateReason?: StateReason | null; outcome?: RunOutcome | null };
  },
  time: (iso: string) => string,
): StateWord {
  if (task.run) {
    const facts = { subtask: true, outcome: task.run.outcome ?? null };
    return stateWord(task.run.state, task.run.stateReason ?? null, facts, time);
  }
  return { ...NOT_STARTED[task.status], tip: '' };
}
