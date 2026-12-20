import { planItemParts } from '@contract/documents/plan-item';

/** A plan item as a person reads it. */
interface PlanItem {
  /** The text before the first colon, or the first sentence. */
  title: string;
  /** What follows the title, one sentence each. */
  sentences: string[];
  files: string[];
  proof: string | null;
  /** A kept capability: its proof and no files, the shape the keep lines are written in. */
  keep: boolean;
}

const KEEP_PROOF = ' - proof: ';
const OPENERS = '([{';
const CLOSERS = ')]}';

/** The positions of the first colon and the sentence ends that stand outside brackets and code. */
function cuts(text: string): { colon: number; ends: number[] } {
  const ends: number[] = [];
  let colon = -1;
  let depth = 0;
  let code = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    const next = text[at + 1];
    if (char === '`') {
      code = !code;
    } else if (!code) {
      if (OPENERS.includes(char)) depth += 1;
      else if (CLOSERS.includes(char)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && next !== undefined && /\s/.test(next)) {
        if (char === ':' && colon < 0) colon = at;
        if (char === '.') ends.push(at);
      }
    }
  }
  return { colon, ends };
}

/** The text cut after each of the given positions, trimmed, without empty pieces. */
function piecesAfter(text: string, positions: number[]): string[] {
  const bounds = [-1, ...positions, text.length - 1];
  return bounds
    .slice(0, -1)
    .map((start, index) => text.slice(start + 1, bounds[index + 1] + 1).trim())
    .filter((piece) => piece !== '');
}

/** Splits the text of an item, apart from its files and proof, into its title and its sentences. */
function titleAndSentences(text: string): { title: string; sentences: string[] } {
  const { colon, ends } = cuts(text);
  const first = ends[0] ?? text.length;
  if (colon >= 0 && colon < first) {
    return {
      title: text.slice(0, colon).trim(),
      sentences: piecesAfter(text.slice(colon + 1), cuts(text.slice(colon + 1)).ends),
    };
  }
  const [title = '', ...sentences] = piecesAfter(text, ends);
  return { title: title.replace(/\.$/, ''), sentences };
}

/** Reads one plan item (`title - files: a, b - proof: p`, or a keep line `capability - proof: p`) for a person. */
export function readPlanItem(item: string): PlanItem {
  const parts = planItemParts(item);
  const proofAt = parts.files.length === 0 && parts.proof === null ? parts.title.lastIndexOf(KEEP_PROOF) : -1;
  if (proofAt >= 0) {
    return {
      ...titleAndSentences(parts.title.slice(0, proofAt)),
      files: [],
      proof: parts.title.slice(proofAt + KEEP_PROOF.length),
      keep: true,
    };
  }
  return { ...titleAndSentences(parts.title), files: parts.files, proof: parts.proof, keep: false };
}
