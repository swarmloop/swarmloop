import type { WaitBudget } from './wait-budget';

/** The part of a response the answers rule reads. */
export interface AnswerResponse {
  url(): string;
  status(): number;
  headers(): Record<string, string>;
  request(): { resourceType(): string; method(): string };
  body(): Promise<Uint8Array>;
}

/** The part of a page the answers rule needs: its responses, and its own address, which the origin defaults to. */
export interface AnswerPage {
  on(event: 'response', handler: (response: AnswerResponse) => void): unknown;
  url(): string;
}

/**
 * An answer a page states as right: its request (the method, and the path with its query) and the status it gets, or
 * `empty` for an empty answer below 400.
 */
export interface StatedAnswer {
  method: string;
  path: string;
  status: number | 'empty';
}

/**
 * The answers a page states. `counted` are the ones the run's base or the task's brief names; `uncounted` are the ones
 * only the run's tree holds, which excuse nothing.
 */
export interface StatedAnswers {
  counted: StatedAnswer[];
  uncounted: StatedAnswer[];
}

const LOADS_DATA = new Set(['fetch', 'xhr']);
/** The content types whose body is judged as text: text, JSON and the JSON types with a suffix. */
const JUDGED_TYPE = /^(text\/|application\/json\b|application\/.*\+json\b)/i;
const NOT_COUNTED =
  "; .swarmloop.json of the tree states this answer, but it was not counted, because neither the run's base nor the task's brief names it";
const decoder = new TextDecoder();

/** One request of a watch: its method and path, and its line once its answer is judged. */
interface Judged {
  method: string;
  path: string;
  line: Promise<string | null>;
}

/** What a page's latest watch holds: its judged requests, the answers it states, and the counted ones that came. */
interface Watch {
  judged: Judged[];
  answers: StatedAnswers;
  seen: Set<StatedAnswer>;
}

/** The watch of each page. A new watch replaces the page's entry. */
const watches = new WeakMap<AnswerPage, Watch>();

/** What a response is, as the stated answers see it. */
interface Got {
  method: string;
  path: string;
  status: number;
  emptyBody: boolean;
}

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

/** A body read at once, as the response arrives. Null when it cannot be read: a redirect, or a navigation took it away. */
async function readBody(response: AnswerResponse): Promise<Uint8Array | null> {
  try {
    return await response.body();
  } catch {
    return null;
  }
}

/** Whether a stated answer is the answer of a response: the same request, and its status, or empty below 400. */
function isStated(line: StatedAnswer, got: Got): boolean {
  if (line.method !== got.method || line.path !== got.path) {
    return false;
  }
  return line.status === 'empty' ? got.status < 400 && got.emptyBody : line.status === got.status;
}

/** The failure of a response that no stated answer covers: an error status, or an empty body of a judged type. */
function failureOf(got: Got, contentType: string | undefined): string | null {
  const request = `the page's request ${got.method} ${got.path}`;
  if (got.status >= 400) {
    return `${request} answered ${got.status}`;
  }
  if (!isJudgedType(contentType)) {
    return null;
  }
  return got.emptyBody ? `${request} answered empty` : null;
}

/**
 * Judges one response. A response that a counted line states passes and marks the line seen; any other is judged as
 * before, and its failure says so when an uncounted line states it. The body is read as the response arrives, when it
 * is needed.
 */
async function judge(response: AnswerResponse, watch: Watch, method: string, path: string): Promise<string | null> {
  const { counted, uncounted } = watch.answers;
  const status = response.status();
  // The headers are read only for an answer below 400: an error is judged by its status alone.
  const contentType = status < 400 ? response.headers()['content-type'] : undefined;
  const stated = [...counted, ...uncounted].some(
    (line) => line.status === 'empty' && line.method === method && line.path === path,
  );
  const body = status < 400 && (isJudgedType(contentType) || stated) ? readBody(response) : null;
  const bytes = body === null ? null : await body;
  const got: Got = { method, path, status, emptyBody: bytes !== null && isEmptyBody(bytes) };
  const passed = counted.filter((line) => isStated(line, got));
  if (passed.length > 0) {
    passed.forEach((line) => watch.seen.add(line));
    return null;
  }
  const failure = failureOf(got, contentType);
  if (failure === null) {
    return null;
  }
  return uncounted.some((line) => isStated(line, got)) ? `${failure}${NOT_COUNTED}` : failure;
}

/**
 * Watches the answers the page gets to its fetch and xhr requests, from this call on, from `origin` (the page's own
 * origin when none is given). Each body is read as its answer arrives, so a page that navigates on is still judged.
 * `answers` are the answers the page states as right; none by default.
 */
export function watchAnswers(
  page: AnswerPage,
  origin?: string,
  answers: StatedAnswers = { counted: [], uncounted: [] },
): void {
  const watch: Watch = { judged: [], answers, seen: new Set() };
  watches.set(page, watch);
  page.on('response', (response) => {
    const appOrigin = origin ?? new URL(page.url()).origin;
    if (new URL(response.url()).origin === appOrigin && LOADS_DATA.has(response.request().resourceType())) {
      const method = response.request().method();
      const path = pathOf(response);
      watch.judged.push({ method, path, line: judge(response, watch, method, path) });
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
  const judged = watches.get(page)?.judged ?? [];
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
      .map(
        ({ method, path }) =>
          `the page's request ${method} ${path} had not finished answering after ${budget.limitMs / 1000} s`,
      );
    return [...lines, ...unread];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The counted answers of the page's watch that no response gave. The responses received so far are judged first: when
 * one of them fails, its failure is the line. Gives nothing when the watch states no counted answer.
 */
export async function missingAnswers(page: AnswerPage, budget?: WaitBudget): Promise<string[]> {
  const watch = watches.get(page);
  if (!watch || watch.answers.counted.length === 0) {
    return [];
  }
  const failures = await answerFailures(page, budget);
  if (failures.length > 0) {
    return failures;
  }
  return watch.answers.counted
    .filter((line) => !watch.seen.has(line))
    .map(
      (line) =>
        `the page's request ${line.method} ${line.path} never answered ${line.status}, the answer stated for it`,
    );
}
