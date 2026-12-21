import type { Page, Response } from '@playwright/test';

/**
 * What one answer of the dashboard's API said. `body` is left out when the answer's body is not judged as text (a picture
 * or another file) and when it could not be read, for example because a navigation took it away.
 */
type ApiAnswer = { url: string; status: number; body?: string };

/** The content types whose body is judged as text: JSON and text. */
const JUDGED_TYPE = /^(text\/|application\/json\b|application\/.*\+json\b)/i;

/**
 * Collects every response of the dashboard's API while the page works. A body is read as its answer arrives, while the
 * page is open, and only where its text is judged, so a test that ends later never reads from a page that is gone.
 */
export function collectApiAnswers(page: Page): Promise<ApiAnswer>[] {
  const answers: Promise<ApiAnswer>[] = [];
  page.on('response', (response) => {
    if (!response.url().includes('/swarmloop-api')) return;
    const { url, status } = { url: response.url(), status: response.status() };
    answers.push(readJudgedBody(response).then((body): ApiAnswer => ({ url, status, body })));
  });
  return answers;
}

/**
 * Reads the body of an answer whose text is judged. Any other body is not read, and a body that cannot be read gives
 * none: such an answer is judged by its status alone.
 */
function readJudgedBody(response: Response): Promise<string | undefined> {
  const contentType = response.headers()['content-type'];
  if (contentType !== undefined && !JUDGED_TYPE.test(contentType.trim())) return Promise.resolve(undefined);
  return response.text().catch(() => undefined);
}

/**
 * One line for each answer that is an error or empty: the path and what it answered. An error is judged by its status;
 * an empty answer is judged by its body, and only where a body was read.
 */
export async function failedAnswers(answers: Promise<ApiAnswer>[]): Promise<string[]> {
  const failed: string[] = [];
  for (const { url, status, body } of await Promise.all(answers)) {
    const empty = body !== undefined && ['', '[]', '{}', 'null'].includes(body.trim());
    if (status >= 400 || empty) {
      failed.push(`${url} answered ${status}${empty ? ' with nothing' : ''}`);
    }
  }
  return failed;
}
