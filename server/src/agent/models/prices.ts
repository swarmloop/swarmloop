import { runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import type { ModelPrice } from '../limits/limits';
import { cellOf, modelSlug, readVendorPage, tableRows } from './vendor-page';

export function parsePriceMarkdown(markdown: string): Record<string, ModelPrice> {
  const prices: Record<string, ModelPrice> = {};
  for (const { header, cells } of tableRows(markdown)) {
    const model = cellOf(cells, header, /^model$/);
    const input = money(cellOf(cells, header, /input/));
    const output = money(cellOf(cells, header, /output/));
    if (!model || input === null || output === null) {
      continue;
    }
    const key = modelSlug(model);
    if (!prices[key]) {
      prices[key] = {
        inputPerMillion: input,
        outputPerMillion: output,
        cacheReadPerMillion: money(cellOf(cells, header, /cache read|cache hit/)),
        cacheWritePerMillion: money(cellOf(cells, header, /^cache write/)),
        cacheWrite5mPerMillion: money(cellOf(cells, header, /5m cache write/)),
        cacheWrite1hPerMillion: money(cellOf(cells, header, /1h cache write/)),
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
  const prices = parsePriceMarkdown(await readVendorPage(source, 'price page', fetchPage));
  if (Object.keys(prices).length === 0) {
    throw new Error(`the price page ${source} holds no price`);
  }
  return prices;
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
