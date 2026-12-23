import type { WaitBudget } from './wait-budget';

/** The part of a response the answers rule reads. */
export interface AnswerResponse {
  url(): string;
  status(): number;
  headers(): Record<string, string>;
  request(): { resourceType(): string };
  body(): Promise<Uint8Array>;
}

/** The part of a page the answers rule needs: its responses, and its own address, which the origin defaults to. */
export interface AnswerPage {
  on(event: 'response', handler: (response: AnswerResponse) => void): unknown;
  url(): string;
}

const LOADS_DATA = new Set(['fetch', 'xhr']);
/** The content types whose body is judged as text: text, JSON and the JSON types with a suffix. */
const JUDGED_TYPE = /^(text\/|application\/json\b|application\/.*\+json\b)/i;
const decoder = new TextDecoder();

/** One request of a watch: its path, and its line once its answer is judged. */
interface Judged {
  path: string;
  line: Promise<string | null>;
}

/** The judged requests of each page's latest watch. A new watch replaces the page's entry. */
const watches = new WeakMap<AnswerPage, Judged[]>();

function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}

function isEmptyBody(body: Uint8Array): boolean {
  const text = decoder.decode(body).trim();
  if (text === '') {
    return true;
  }
  try {
    const value: unknown = JSON.parse(text);
    return value === null || (Array.isArray(value) && value.length === 0) || isEmptyObject(value);
  } catch {
    return false;
  }
}

/** A missing content type is judged, as a body with no type says nothing that would leave it out. */
function isJudgedType(contentType: string | undefined): boolean {
  return contentType === undefined || JUDGED_TYPE.test(contentType.trim());
}

function pathOf(response: AnswerResponse): string {
  const url = new URL(response.url());
  return `${url.pathname}${url.search}`;
}

async function judge(response: AnswerResponse, path: string): Promise<string | null> {
  const status = response.status();
  if (status >= 400) {
    return `the page's request ${path} answered ${status}`;
  }
  if (!isJudgedType(response.headers()['content-type'])) {
    return null;
  }
  try {
    return isEmptyBody(await response.body()) ? `the page's request ${path} answered empty` : null;
  } catch {
    // A body that cannot be read (a redirect, or a navigation that took it away) was not used by the page.
    return null;
  }
}

/**
 * Watches the answers the page gets to its fetch and xhr requests, from this call on, from `origin` (the page's own
 * origin when none is given). Each body is read as its answer arrives, so a page that navigates on is still judged.
 */
export function watchAnswers(page: AnswerPage, origin?: string): void {
  const judged: Judged[] = [];
  watches.set(page, judged);
  page.on('response', (response) => {
    const appOrigin = origin ?? new URL(page.url()).origin;
    if (new URL(response.url()).origin === appOrigin && LOADS_DATA.has(response.request().resourceType())) {
      const path = pathOf(response);
      judged.push({ path, line: judge(response, path) });
    }
  });
}

/** Stands for an answer that was still being read when the budget ran out. */
const UNREAD = Symbol('unread');

/**
 * One line for each request of the page's watch that answered 400 or more, or empty, in arrival order. With a budget,
 * the answers are read for what it leaves; each request still unread then gives a line of its own, after the others.
 */
export async function answerFailures(page: AnswerPage, budget?: WaitBudget): Promise<string[]> {
  const judged = watches.get(page) ?? [];
  if (!budget) {
    return (await Promise.all(judged.map(({ line }) => line))).filter((line): line is string => line !== null);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ranOut = new Promise<typeof UNREAD>((resolve) => {
    timer = setTimeout(() => resolve(UNREAD), budget.leftMs());
  });
  try {
    const read = await Promise.all(judged.map(({ line }) => Promise.race([line, ranOut])));
    const lines = read.filter((line): line is string => line !== null && line !== UNREAD);
    const unread = judged
      .filter((_, index) => read[index] === UNREAD)
      .map(({ path }) => `the page's request ${path} had not finished answering after ${budget.limitMs / 1000} s`);
    return [...lines, ...unread];
  } finally {
    clearTimeout(timer);
  }
}
