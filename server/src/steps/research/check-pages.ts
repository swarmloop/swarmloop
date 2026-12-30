import type { CheckAnswer } from '../../agent-result/definitions/plan/research';

/** The error for a name the project's screens lack: a question for a person, never a guess. */
function unknownPageError(name: string, known: string[]): string {
  return `${name} is not a page in screens.pages (pages: ${known.join(', ')}). Do not guess: ask a person in questions which page is meant.`;
}

/**
 * What is wrong with the pages an answer asks to check, for the agent to fix: a name the project's screens lack is
 * a question for a person, never a guess. A subtask (its parent's pages given, `[]` when the parent stored none) may
 * not go beyond the pages the run that started it checks.
 */
export function checkPageErrors(
  answered: string[] | undefined,
  known: string[],
  parentPages: string[] | null,
): string[] {
  return (answered ?? []).flatMap((name) => {
    if (!known.includes(name)) {
      return [unknownPageError(name, known)];
    }
    if (parentPages && !parentPages.includes(name)) {
      return [
        `${name} is not a page the run that started this task checks (${parentPages.join(', ')}); a page beyond them is a question for it.`,
      ];
    }
    return [];
  });
}

/**
 * What is wrong with the answers the brief names as right: a page the project's screens lack is refused as in
 * `checkPageErrors`. A subtask (its parent's answers given, `[]` when the parent stored none) may not name an answer
 * the run that started it does not name, with the same page, method, path and status.
 */
export function checkAnswerErrors(
  answered: CheckAnswer[] | undefined,
  known: string[],
  parentAnswers: CheckAnswer[] | null,
): string[] {
  return (answered ?? []).flatMap((answer) => {
    if (!known.includes(answer.page)) {
      return [unknownPageError(answer.page, known)];
    }
    if (parentAnswers && !parentAnswers.some((parent) => sameAnswer(parent, answer))) {
      return [
        `${answer.method} ${answer.path} on ${answer.page} (${answer.status}) is not an answer the run that started this task records; an answer beyond those of that run is a question for it.`,
      ];
    }
    return [];
  });
}

function sameAnswer(a: CheckAnswer, b: CheckAnswer): boolean {
  return a.page === b.page && a.method === b.method && a.path === b.path && a.status === b.status;
}
