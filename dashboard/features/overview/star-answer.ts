import { useKeptChoice } from '../../lib/appearance/kept-choice';

const KEY = 'swarmloop.overview.star';
const FOLLOWED = 'followed';
const MAX_CLOSES = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The star answer the browser keeps: followed, or the number of closes with the time of the last one; null when never answered. */
type StarAnswer = 'followed' | { closes: number; at: number } | null;

function closesOf(parsed: unknown): { closes: number; at: number } | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { closes, at } = parsed as { closes?: unknown; at?: unknown };
  return typeof closes === 'number' && typeof at === 'number' ? { closes, at } : null;
}

/** A kept value read as an answer; a missing or unreadable value means never answered. */
export function parseStarAnswer(value: string | null): StarAnswer {
  if (value === FOLLOWED) return FOLLOWED;
  if (value === null) return null;
  try {
    return closesOf(JSON.parse(value));
  } catch {
    return null;
  }
}

/**
 * Whether the star card shows: a merge of the shown backlog, the link never followed, fewer than seven closes, and after a
 * close a full day with a merge later than that close.
 */
export function showsStar(answer: StarAnswer, lastMergeAt: string | null, now: number): boolean {
  if (lastMergeAt === null || answer === FOLLOWED) return false;
  if (answer === null) return true;
  return answer.closes < MAX_CLOSES && now - answer.at >= DAY_MS && Date.parse(lastMergeAt) > answer.at;
}

/** The star answer the browser keeps, with what the card does with it: the link was followed, or the card was closed at a time. */
export function useStarAnswer(): { answer: StarAnswer; follow: () => void; close: (now: number) => void } {
  const [value, setValue] = useKeptChoice(KEY);
  const answer = parseStarAnswer(value);
  const closes = answer === null || answer === FOLLOWED ? 0 : answer.closes;
  return {
    answer,
    follow: () => setValue(FOLLOWED),
    close: (now) => setValue(JSON.stringify({ closes: closes + 1, at: now })),
  };
}
