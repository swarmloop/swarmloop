import type { StatedAnswer, StatedAnswers } from '../../contract/settled/answers';
import type { ScreenPage } from '../image/manifest-types';

/** An answer the brief names as right, with the page it is for. */
export type NamedAnswer = StatedAnswer & { page: string };

function sameAnswer(line: StatedAnswer, other: StatedAnswer): boolean {
  return line.method === other.method && line.path === other.path && line.status === other.status;
}

/**
 * Splits the answers one tree page states into the counted and the uncounted ones. A line counts when the base's page of
 * the same name states the same method, path and status, or when a named entry of this page has them. Only the lines the
 * tree page states are judged, so a named entry that the page does not state is in neither list. Without base pages, the
 * base states nothing.
 */
export function statedAnswers(
  page: ScreenPage,
  basePages: ScreenPage[] | undefined,
  named: NamedAnswer[],
): StatedAnswers {
  const baseLines = basePages?.find((base) => base.name === page.name)?.answers ?? [];
  const namedLines = named.filter((entry) => entry.page === page.name);
  const counted: StatedAnswer[] = [];
  const uncounted: StatedAnswer[] = [];
  for (const line of page.answers ?? []) {
    const accepted = [...baseLines, ...namedLines].some((other) => sameAnswer(line, other));
    (accepted ? counted : uncounted).push(line);
  }
  return { counted, uncounted };
}
