import type { Page } from '@playwright/test';

/** What one answer of the dashboard's API said, read while the page was open. */
type ApiAnswer = { url: string; status: number } & ({ body: string } | { unreadable: string });

/**
 * Collects every response of the dashboard's API while the page works. Each body is read as its answer arrives, while
 * the page is open, so a test that ends later never reads from a page that is gone.
 */
export function collectApiAnswers(page: Page): Promise<ApiAnswer>[] {
  const answers: Promise<ApiAnswer>[] = [];
  page.on('response', (response) => {
    if (!response.url().includes('/swarmloop-api')) return;
    const { url, status } = { url: response.url(), status: response.status() };
    answers.push(
      response.text().then(
        (body): ApiAnswer => ({ url, status, body }),
        (error: unknown): ApiAnswer => ({
          url,
          status,
          unreadable: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
  });
  return answers;
}

/** One line for each answer that is an error or empty: the path and what it answered. */
export async function failedAnswers(answers: Promise<ApiAnswer>[]): Promise<string[]> {
  const failed: string[] = [];
  for (const answer of await Promise.all(answers)) {
    if ('unreadable' in answer) {
      failed.push(`${answer.url} answered ${answer.status} and its body could not be read: ${answer.unreadable}`);
      continue;
    }
    const empty = ['', '[]', '{}', 'null'].includes(answer.body.trim());
    if (answer.status >= 400 || empty) {
      failed.push(`${answer.url} answered ${answer.status}${empty ? ' with nothing' : ''}`);
    }
  }
  return failed;
}
