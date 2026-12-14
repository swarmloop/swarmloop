import { STEPS, STORED_REVIEW_STEPS } from '../../contract/steps/steps';

/** Every step that writes an output file. */
export const OUTPUT_STEPS: readonly string[] = [...STEPS, ...STORED_REVIEW_STEPS, 'code-review-report', 'chat'];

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

/** The kinds of file swarmloop writes for a run in `data/`. */
type RunFileKind = 'output' | 'launches' | 'session';

const SUFFIXES = {
  output: '-output.txt',
  launches: '-launches.txt',
  session: '-session.json',
} as const;

/** The name of a run's file in `data/`: every writer names its file through this. */
export function runFileName(key: string, body: string, kind: RunFileKind): string {
  return `${key}-${body}${SUFFIXES[kind]}`;
}
