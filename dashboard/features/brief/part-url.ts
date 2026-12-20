import { PART_WORD } from '../../lib/view-paths';

/** A part of the Brief & plan tab. */
export type BriefPartName = 'brief' | 'plan' | 'decisions';

const PARTS: readonly BriefPartName[] = ['brief', 'plan', 'decisions'];

/** The part the query words name: Brief when none or an unknown one is named, and also for Decisions on a run that is not an epic. */
export function readPart(words: URLSearchParams, isEpic: boolean): BriefPartName {
  const word = words.get(PART_WORD);
  const part = PARTS.find((name) => name === word) ?? 'brief';
  return part === 'decisions' && !isEpic ? 'brief' : part;
}

/** The change of the query words that opens a part, to hand to `useViewUrl().go`; Brief drops the word. */
export function partWords(part: BriefPartName): Record<string, string | null> {
  return { [PART_WORD]: part === 'brief' ? null : part };
}
