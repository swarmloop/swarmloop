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
