import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { withDeclaredCacheRates } from './declared-cache-rates';
import type { ModelPrice } from '../limits/limits';

const DAY_MS = 24 * 60 * 60 * 1000;

export function parsePriceMarkdown(markdown: string): Record<string, ModelPrice> {
  const prices: Record<string, ModelPrice> = {};
  let header: string[] | null = null;
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) {
      header = null;
      continue;
    }
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    if (!header) {
      header = cells.map((cell) => cell.toLowerCase());
      continue;
    }
    const model = cell(cells, header, /^model$/);
    const input = money(cell(cells, header, /input/));
    const output = money(cell(cells, header, /output/));
    if (!model || input === null || output === null) {
      continue;
    }
    const key = slug(model);
    if (!prices[key]) {
      prices[key] = {
        inputPerMillion: input,
        outputPerMillion: output,
        cacheReadPerMillion: money(cell(cells, header, /cache read|cache hit/)),
        cacheWritePerMillion: money(cell(cells, header, /^cache write/)),
        cacheWrite5mPerMillion: money(cell(cells, header, /5m cache write/)),
        cacheWrite1hPerMillion: money(cell(cells, header, /1h cache write/)),
      };
    }
  }
  return prices;
}

/** Reads a runtime's price page. A page that cannot be read, is not ok or holds no price throws with the reason. */
export async function fetchPriceTable(
  runtime: RuntimeName,
  fetchPage: typeof fetch = fetch,
): Promise<Record<string, ModelPrice>> {
  const source = runtimeFor(runtime).priceSource;
  const response = await fetchPage(source, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`the price page ${source} answered ${response.status}`);
  }
  const prices = parsePriceMarkdown(await response.text());
  if (Object.keys(prices).length === 0) {
    throw new Error(`the price page ${source} holds no price`);
  }
  return prices;
}

export async function loadPriceTable(
  root: string,
  runtime: RuntimeName,
  now: number,
  fetchPage: typeof fetch = fetch,
): Promise<Record<string, ModelPrice>> {
  const file = join(root, 'data', `price-cache-${runtime}.json`);
  const cached = await readCache(file);
  const young = cached !== null && now - Date.parse(cached.fetchedAt) < DAY_MS;
  if (cached && young && hasCacheRates(cached.prices)) {
    return withDeclaredCacheRates(cached.prices, runtime);
  }
  try {
    const response = await fetchPage(runtimeFor(runtime).priceSource, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      return withDeclaredCacheRates(cached?.prices ?? {}, runtime);
    }
    const prices = parsePriceMarkdown(await response.text());
    if (Object.keys(prices).length === 0) {
      return withDeclaredCacheRates(cached?.prices ?? {}, runtime);
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ fetchedAt: new Date(now).toISOString(), prices })}\n`);
    return withDeclaredCacheRates(prices, runtime);
  } catch {
    return withDeclaredCacheRates(cached?.prices ?? {}, runtime);
  }
}

function hasCacheRates(prices: Record<string, ModelPrice>): boolean {
  return Object.values(prices).every(
    (row) => 'cacheReadPerMillion' in row && 'cacheWritePerMillion' in row && 'cacheWrite1hPerMillion' in row,
  );
}

function cell(cells: string[], header: string[], pattern: RegExp): string | undefined {
  const index = header.findIndex((name) => pattern.test(name));
  return index < 0 ? undefined : cells[index];
}

function money(value: string | undefined): number | null {
  if (!value || value === '-') {
    return null;
  }
  const match = value.match(/(\d+(?:\.\d+)?)/);
  if (!match) {
    return null;
  }
  const amount = Number(match[1]);
  return Number.isFinite(amount) ? amount : null;
}

function slug(name: string): string {
  const fast = /\bfast\b/i.test(name);
  const base = name
    .replace(/\(.*?\)/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return fast && !base.endsWith('-fast') ? `${base}-fast` : base;
}

async function readCache(file: string): Promise<{ fetchedAt: string; prices: Record<string, ModelPrice> } | null> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { fetchedAt?: unknown; prices?: unknown };
    if (typeof parsed.fetchedAt !== 'string' || !parsed.prices || typeof parsed.prices !== 'object') {
      return null;
    }
    return { fetchedAt: parsed.fetchedAt, prices: parsed.prices as Record<string, ModelPrice> };
  } catch {
    return null;
  }
}
