import { join } from 'path';
import { STEPS, STORED_REVIEW_STEPS } from '../../contract/steps/steps';

/** For each step, the suffixes of its sibling steps ("code-review" has "report"): an id that starts so is the file of the sibling. */
const SIBLING_SUFFIXES: ReadonlyMap<string, readonly string[]> = new Map(
  [...STEPS, ...STORED_REVIEW_STEPS].map((step) => [
    step,
    [...STEPS, ...STORED_REVIEW_STEPS]
      .filter((other) => other !== step && other.startsWith(`${step}-`))
      .map((other) => other.slice(step.length + 1)),
  ]),
);

/** True when the id is a non-empty id of an attempt of this step, not the start of a sibling step's name. */
export function isAttemptId(step: string, id: string): boolean {
  return (
    id !== '' && !(SIBLING_SUFFIXES.get(step) ?? []).some((sibling) => id === sibling || id.startsWith(`${sibling}-`))
  );
}

/** The kinds of file swarmloop wrote for a run in `data/` before a run's files moved into the database and its own folder. */
type RunFileKind = 'output' | 'launches' | 'session';

const SUFFIXES = {
  output: '-output.txt',
  launches: '-launches.txt',
  session: '-session.json',
} as const;

/** The legacy name of a run's file in `data/`: the old migrations and the upgrade find the files by it. */
export function runFileName(key: string, body: string, kind: RunFileKind): string {
  return `${key}-${body}${SUFFIXES[kind]}`;
}

/** The legacy output file of one attempt of a step in `data/`. Nothing writes it any more. */
export function attemptOutputPath(root: string, key: string, step: string, attemptId: string): string {
  return join(root, 'data', runFileName(key, `${step}-${attemptId}`, 'output'));
}

/** The line that marked the start of each launch in a step's output file, which older outputs still hold. */
const LAUNCH_MARKER = 'process started';

/** The text without any marker line (the marker and its line break). */
export function withoutLaunchMarkers(text: string): string {
  return text.split(`${LAUNCH_MARKER}\n`).join('');
}

/** Every step that wrote an output, a launch count or a session in `data/`, and the planner's own chat. */
const LEGACY_STEPS: ReadonlySet<string> = new Set([...STEPS, ...STORED_REVIEW_STEPS, 'code-review-report', 'chat']);

/** The steps the server ran as shell commands; their output file is a log, not an agent's stream. */
const SHELL_PHASES = ['setup', 'checks'] as const;

/** The flat check command file of a run from before the log folder: `checks-<attempt>-command-<n>-log.txt`. */
const FLAT_CHECK_LOG = /^checks-(?:.*-)?command-\d+-log\.txt$/;
const LOG_SUFFIX = '-log.txt';
/** The step of a planner turn's transcript file, which no run owns. */
const PLANNER_TURN_OUTPUT = '-backlog-plan-output.txt';

type LegacyKind =
  'session' | 'launches' | 'output' | 'shell-output' | 'check-log' | 'planner-transcript' | 'unknown-step';

/** What the name of a file in `data/` says: its owner, its kind, and the step and attempt it names. */
export interface LegacyName {
  key: string;
  kind: LegacyKind;
  /** The step of the file; the shell phase for a shell output; the name after the key for a flat check log. */
  step: string;
  attemptId: string | null;
}

function shellPhase(body: string): (typeof SHELL_PHASES)[number] | null {
  return SHELL_PHASES.find((phase) => body === phase || (phase === 'setup' && body.endsWith(`-${phase}`))) ?? null;
}

/** The step and attempt an output body names: a step alone, or a step then its attempt id. Null when no step is named. */
function outputStep(body: string): { step: string; attemptId: string | null } | null {
  if (LEGACY_STEPS.has(body)) {
    return { step: body, attemptId: null };
  }
  let found: { step: string; attemptId: string } | null = null;
  for (let at = body.indexOf('-'); at !== -1; at = body.indexOf('-', at + 1)) {
    const step = body.slice(0, at);
    if (LEGACY_STEPS.has(step) && isAttemptId(step, body.slice(at + 1))) {
      found = { step, attemptId: body.slice(at + 1) };
    }
  }
  return found;
}

function ofRest(key: string, rest: string): LegacyName {
  const unknown: LegacyName = { key, kind: 'unknown-step', step: rest, attemptId: null };
  if (FLAT_CHECK_LOG.test(rest)) {
    return { key, kind: 'check-log', step: rest.slice(0, -LOG_SUFFIX.length), attemptId: null };
  }
  if (rest.endsWith(SUFFIXES.output)) {
    const body = rest.slice(0, -SUFFIXES.output.length);
    const phase = shellPhase(body);
    if (phase) {
      return { key, kind: 'shell-output', step: phase, attemptId: null };
    }
    const named = outputStep(body);
    return named ? { key, kind: 'output', ...named } : { ...unknown, step: body };
  }
  for (const kind of ['launches', 'session'] as const) {
    if (rest.endsWith(SUFFIXES[kind])) {
      const body = rest.slice(0, -SUFFIXES[kind].length);
      return LEGACY_STEPS.has(body) ? { key, kind, step: body, attemptId: null } : { ...unknown, step: body };
    }
  }
  return unknown;
}

/** The better of two readings of one name: one that names a step, then the longer step, then the longer key. Of two that name none, the longer key. */
function better(next: LegacyName, best: LegacyName): boolean {
  const named = (name: LegacyName) => name.kind !== 'unknown-step';
  if (named(next) !== named(best)) {
    return named(next);
  }
  if (named(next) && next.step.length !== best.step.length) {
    return next.step.length > best.step.length;
  }
  return next.key.length > best.key.length;
}

/**
 * The owner and kind of a file name in `data/`, among the keys of the runs and planner chats the database knows. A file
 * belongs to the key it matches best, not to a key that is only a prefix of another run's. Null for a name that no key
 * owns, a later `<key>--N` session of another run, and any file that is not one swarmloop wrote for a run.
 */
export function classifyLegacyName(entry: string, keys: ReadonlySet<string>): LegacyName | null {
  if (entry.endsWith(PLANNER_TURN_OUTPUT) && entry.length > PLANNER_TURN_OUTPUT.length) {
    return {
      key: entry.slice(0, -PLANNER_TURN_OUTPUT.length),
      kind: 'planner-transcript',
      step: 'backlog-plan',
      attemptId: null,
    };
  }
  let best: LegacyName | null = null;
  for (let at = entry.indexOf('-'); at !== -1; at = entry.indexOf('-', at + 1)) {
    const key = entry.slice(0, at);
    if (!keys.has(key) || entry[at + 1] === '-') {
      continue;
    }
    const reading = ofRest(key, entry.slice(at + 1));
    if (!best || better(reading, best)) {
      best = reading;
    }
  }
  return best;
}
