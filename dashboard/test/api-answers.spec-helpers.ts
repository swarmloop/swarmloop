import type { Page, Response } from '@playwright/test';

/** Collects every response of the dashboard's API while the page works. */
export function collectApiAnswers(page: Page): Response[] {
  const responses: Response[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/swarmloop-api')) responses.push(response);
  });
  return responses;
}

/** One line for each answer that is an error or empty: the path and what it answered. */
export async function failedAnswers(responses: Response[]): Promise<string[]> {
  const failed: string[] = [];
  for (const response of responses) {
    const body = (await response.text()).trim();
    const empty = ['', '[]', '{}', 'null'].includes(body);
    if (response.status() >= 400 || empty) {
      failed.push(`${response.url()} answered ${response.status()}${empty ? ' with nothing' : ''}`);
    }
  }
  return failed;
}
