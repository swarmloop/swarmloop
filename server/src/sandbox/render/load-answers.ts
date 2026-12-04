/** The part of a response the load rule reads. */
export interface LoadResponse {
  url(): string;
  status(): number;
  body(): Promise<Buffer>;
  request(): { resourceType(): string };
}

/** The part of a page the load rule needs: its responses. */
export interface LoadPage {
  on(event: 'response', handler: (response: LoadResponse) => void): unknown;
}

const LOADS_DATA = new Set(['fetch', 'xhr']);

function isEmptyBody(body: Buffer): boolean {
  const text = body.toString('utf8').trim();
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

function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}

async function judge(response: LoadResponse): Promise<string | null> {
  const url = new URL(response.url());
  const path = `${url.pathname}${url.search}`;
  const status = response.status();
  if (status >= 400) {
    return `the page's request ${path} answered ${status}`;
  }
  try {
    return isEmptyBody(await response.body()) ? `the page's request ${path} answered empty` : null;
  } catch {
    // A body that cannot be read (a redirect, an aborted answer) was not used by the page.
    return null;
  }
}

/**
 * Watches the answers the page gets from its own origin to its fetch and xhr requests, from this call on.
 * `failures()` waits for every answer seen and gives one line per request that answered 400 or more, or empty.
 */
export function watchLoadAnswers(page: LoadPage, origin: string): { failures(): Promise<string[]> } {
  const judged: Promise<string | null>[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).origin === origin && LOADS_DATA.has(response.request().resourceType())) {
      judged.push(judge(response));
    }
  });
  return {
    failures: async () => (await Promise.all(judged)).filter((line): line is string => line !== null),
  };
}
