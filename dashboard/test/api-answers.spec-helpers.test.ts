import { EventEmitter } from 'node:events';
import type { Page, Response } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { collectApiAnswers, failedAnswers } from './api-answers.spec-helpers';

const GONE = 'Target page, context or browser has been closed';

/** A response whose body is read with `text`; a spy on `text` shows when it is read. */
function responseOf(url: string, status: number, text: () => Promise<string>): Response {
  return { url: () => url, status: () => status, text } as unknown as Response;
}

function pageWithAnswers(): { page: Page; emit: (response: Response) => void } {
  const events = new EventEmitter();
  return {
    page: events as unknown as Page,
    emit: (response) => events.emit('response', response),
  };
}

describe('collectApiAnswers and failedAnswers', () => {
  it('names an error answer and an empty answer, and leaves a good answer out', async () => {
    const { page, emit } = pageWithAnswers();
    const answers = collectApiAnswers(page);
    emit(responseOf('http://x/swarmloop-api/runs', 500, () => Promise.resolve('boom')));
    emit(responseOf('http://x/swarmloop-api/tasks', 200, () => Promise.resolve(' [] ')));
    emit(responseOf('http://x/swarmloop-api/settings', 200, () => Promise.resolve('{"a":1}')));
    expect(await failedAnswers(answers)).toEqual([
      'http://x/swarmloop-api/runs answered 500',
      'http://x/swarmloop-api/tasks answered 200 with nothing',
    ]);
  });

  it('reads a body when its response arrives, so the page may be gone when the answers are judged', async () => {
    const { page, emit } = pageWithAnswers();
    let pageOpen = true;
    const text = (body: string) => (): Promise<string> =>
      pageOpen ? Promise.resolve(body) : Promise.reject(new Error(GONE));
    const answers = collectApiAnswers(page);
    emit(responseOf('http://x/swarmloop-api/runs', 200, text('')));
    emit(responseOf('http://x/swarmloop-api/tasks', 200, text('[{"id":1}]')));
    await Promise.all(answers);
    pageOpen = false;
    expect(await failedAnswers(answers)).toEqual(['http://x/swarmloop-api/runs answered 200 with nothing']);
  });

  it('names an answer whose body cannot be read while the page is open', async () => {
    const { page, emit } = pageWithAnswers();
    const answers = collectApiAnswers(page);
    emit(
      responseOf('http://x/swarmloop-api/runs', 302, () =>
        Promise.reject(new Error('No resource with given identifier')),
      ),
    );
    expect(await failedAnswers(answers)).toEqual([
      'http://x/swarmloop-api/runs answered 302 and its body could not be read: No resource with given identifier',
    ]);
  });

  it('ignores a response that is not of the dashboard API', async () => {
    const { page, emit } = pageWithAnswers();
    const answers = collectApiAnswers(page);
    emit(responseOf('http://x/_next/static/chunk.js', 404, () => Promise.resolve('')));
    expect(answers).toEqual([]);
    expect(await failedAnswers(answers)).toEqual([]);
  });
});
